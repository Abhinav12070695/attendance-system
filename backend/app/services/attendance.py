"""Attendance rules: punch-in / punch-out with face verification, corrections and day status.

Policy (see also services/policy.py):
  - One attendance session per employee per calendar day (APP_TIMEZONE). A completed day
    cannot be punched into again; an administrator can correct records instead.
  - Overnight work: a session belongs to the day of its punch-in and can be punched out the
    next day, up to max_session_hours after punch-in.
  - Missing punch-out: after max_session_hours the session is closed as "incomplete"
    (no duration). The employee can punch in again on a later day. An administrator can
    correct the punch-out time; the correction is recorded with a note.
  - All times come from the server clock (UTC); the client never sends a timestamp.

Order of operations for a punch:
  1. Cheap state checks (employee exists/active, today's and any open session).
  2. Face verification (CPU-heavy, no database writes yet).
  3. Atomic write guarded by database constraints:
       - punch-in  -> unique indexes: one open session per employee, one session per day
       - punch-out -> conditional update matching {_id, status: "open"}
     so duplicate or concurrent requests cannot create two sessions or close one twice."""

from datetime import timedelta
from typing import Any

from bson import ObjectId
from pymongo import ReturnDocument
from pymongo.database import Database
from pymongo.errors import DuplicateKeyError

from app.errors import AppError
from app.serializers import attendance_out, employee_out
from app.services.face import FaceEngine, compare_to_template
from app.services.policy import Policy, close_stale_sessions, get_policy
from app.utils_time import aware, local_date_str, local_today, utcnow

ALREADY_OPEN_MSG = "This employee is already punched in. Punch out before punching in again."


def _day_key(employee_oid: ObjectId, day: str) -> str:
    return f"{employee_oid}:{day}"


def check_transition(db: Database, employee: dict, action: str, now: Any) -> dict | None:
    """Validate an action against the employee's CURRENT stored state (re-read from MongoDB).

    Returns the open session for punch-out. Raises AppError when the action is not allowed.
    The database constraints in commit_punch() still guard against races after this check."""
    oid = employee["_id"]
    today = local_date_str(now)
    open_session = db.attendance.find_one({"employee_id": oid, "status": "open"})

    if action == "punch_in":
        if employee["status"] != "active":
            raise AppError(409, "EMPLOYEE_INACTIVE", "This employee is inactive and cannot record new attendance.")
        if open_session is not None:
            if open_session["punch_date"] == today:
                raise AppError(409, "ALREADY_PUNCHED_IN", ALREADY_OPEN_MSG)
            raise AppError(
                409,
                "PREVIOUS_SESSION_OPEN",
                f"The session started on {open_session['punch_date']} is still open. Punch out first.",
            )
        todays = db.attendance.find_one({"employee_id": oid, "punch_date": today})
        if todays is not None:
            if todays["status"] == "incomplete":
                raise AppError(
                    409,
                    "DAY_INCOMPLETE",
                    "Today's session was closed as incomplete. Ask an administrator to correct it.",
                )
            raise AppError(
                409,
                "ALREADY_COMPLETED_TODAY",
                "Attendance for today is already complete. Only one session per day is recorded.",
            )
        return None
    if action == "punch_out":
        # Allowed for inactive employees so that an open session can always be closed.
        if open_session is None:
            raise AppError(
                409,
                "NOT_PUNCHED_IN",
                "There is no open punch-in for this employee, so there is nothing to close.",
            )
        if aware(open_session["punch_in_at"]) >= now:
            raise AppError(
                409,
                "INVALID_TIME_ORDER",
                "The punch-out time cannot be earlier than the punch-in time. Check the server clock.",
            )
        return open_session
    raise AppError(422, "INVALID_ACTION", "Action must be punch_in or punch_out.")


def commit_punch(db: Database, employee: dict, action: str, verification: dict, now: Any, open_session: dict | None) -> dict:
    """Atomic write guarded by database constraints (see module docstring)."""
    oid = employee["_id"]
    if action == "punch_in":
        today = local_date_str(now)
        document = {
            "employee_id": oid,
            "emp_code": employee["emp_code"],
            "employee_name": employee["name"],
            "punch_date": today,
            "day_key": _day_key(oid, today),
            "status": "open",
            "punch_in_at": now,
            "punch_out_at": None,
            "punch_in_verification": verification,
            "punch_out_verification": None,
            "correction": None,
            "created_at": now,
            "updated_at": now,
        }
        try:
            result = db.attendance.insert_one(document)
        except DuplicateKeyError:
            # Another request won the race; a unique index rejected this one.
            raise AppError(409, "ALREADY_PUNCHED_IN", "Attendance for today was just recorded by another request.")
        document["_id"] = result.inserted_id
        return document

    assert open_session is not None
    updated = db.attendance.find_one_and_update(
        {"_id": open_session["_id"], "status": "open"},
        {
            "$set": {
                "status": "completed",
                "punch_out_at": now,
                "punch_out_verification": verification,
                "updated_at": now,
            }
        },
        return_document=ReturnDocument.AFTER,
    )
    if updated is None:
        raise AppError(
            409,
            "CONCURRENT_UPDATE",
            "This attendance session was already closed by another request. Refresh and try again.",
        )
    return updated


def punch(
    db: Database,
    employee_oid: ObjectId,
    action: str,
    rgb_image: Any,
    engine: FaceEngine,
) -> tuple[dict, str, Policy]:
    """1:1 punch: the employee is known (chosen at the station, or the signed-in employee)."""
    now = utcnow()
    policy = get_policy(db)
    close_stale_sessions(db, policy, now)

    employee = db.employees.find_one({"_id": employee_oid})
    if employee is None:
        raise AppError(404, "EMPLOYEE_NOT_FOUND", "Employee not found.")

    open_session = check_transition(db, employee, action, now)

    template = db.face_templates.find_one({"employee_id": employee_oid})
    if template is None:
        raise AppError(
            409,
            "NO_FACE_REGISTERED",
            "No face is registered for this employee yet. An administrator must register it first.",
        )

    probe = engine.represent(rgb_image)
    verification = compare_to_template(engine, template, probe)
    verification["at"] = now
    if not verification["verified"]:
        raise AppError(
            422,
            "FACE_NOT_MATCHED",
            "The face did not match the registered photo. Attendance was not recorded.",
            distance=verification["distance"],
            threshold=verification["threshold"],
        )

    document = commit_punch(db, employee, action, verification, now, open_session)
    return document, ("Punch-in recorded." if action == "punch_in" else "Punch-out recorded."), policy


def correct_session(db: Database, attendance_oid: ObjectId, punch_out_at: Any, note: str, admin: dict) -> dict:
    """Administrator fix for a missing punch-out (open or incomplete session)."""
    now = utcnow()
    session = db.attendance.find_one({"_id": attendance_oid})
    if session is None:
        raise AppError(404, "ATTENDANCE_NOT_FOUND", "Attendance record not found.")
    if session["status"] == "completed":
        raise AppError(409, "ALREADY_COMPLETED", "This session already has a punch-out.")
    punch_in = aware(session["punch_in_at"])
    punch_out = aware(punch_out_at)
    if punch_out <= punch_in:
        raise AppError(422, "INVALID_TIME_ORDER", "The punch-out time must be after the punch-in time.")
    if punch_out > now:
        raise AppError(422, "FUTURE_TIME", "The punch-out time cannot be in the future.")
    if punch_out - punch_in > timedelta(hours=24):
        raise AppError(422, "SESSION_TOO_LONG", "A session cannot be longer than 24 hours.")

    updated = db.attendance.find_one_and_update(
        {"_id": attendance_oid, "status": session["status"]},
        {
            "$set": {
                "status": "completed",
                "punch_out_at": punch_out,
                "updated_at": now,
                "correction": {
                    "by": admin["_id"],
                    "by_name": admin["full_name"],
                    "at": now,
                    "note": note,
                    "previous_status": session["status"],
                },
            }
        },
        return_document=ReturnDocument.AFTER,
    )
    if updated is None:
        raise AppError(409, "CONCURRENT_UPDATE", "The record changed while you were editing it. Refresh and try again.")
    return updated


def day_status(db: Database, employee: dict, account: dict | None = None) -> dict:
    """Today's attendance state for one employee, with the next allowed action."""
    now = utcnow()
    policy = get_policy(db)
    close_stale_sessions(db, policy, now)
    today_date = local_today(now)
    today = today_date.isoformat()
    oid = employee["_id"]

    open_session = db.attendance.find_one({"employee_id": oid, "status": "open"})
    todays = db.attendance.find_one({"employee_id": oid, "punch_date": today}, sort=[("punch_in_at", -1)])

    next_action: str | None = None
    if open_session is not None:
        state = "on_shift"
        next_action = "punch_out"
        since = "today" if open_session["punch_date"] == today else f"on {open_session['punch_date']}"
        message = f"Punched in {since}. Punch out at the end of the shift."
    elif todays is not None and todays["status"] == "completed":
        state, message = "completed", "Attendance for today is complete."
    elif todays is not None and todays["status"] == "incomplete":
        state, message = "incomplete", "Today's session was closed without a punch-out. An administrator can correct it."
    else:
        state = "not_started"
        next_action = "punch_in"
        message = "Not punched in yet today."

    if next_action == "punch_in" and employee["status"] != "active":
        next_action, message = None, "This employee is inactive and cannot record new attendance."
    elif next_action and not employee.get("has_face"):
        next_action, message = None, "No face is registered yet. An administrator must register it first."

    return {
        "employee": employee_out(employee, account),
        "date": today,
        "state": state,
        "next_action": next_action,
        "message": message,
        "open_session": attendance_out(open_session, policy) if open_session else None,
        "today_session": attendance_out(todays, policy) if todays else None,
        "working_day": policy.is_working_day(today_date),
        "holiday_name": policy.holiday_name(today_date),
        "work_start": policy.work_start.strftime("%H:%M") if policy.work_start else None,
        "work_end": policy.work_end.strftime("%H:%M") if policy.work_end else None,
    }
