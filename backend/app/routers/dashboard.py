"""Administrator dashboard. Every figure is computed from stored records.

For the selected date D (default: today, in APP_TIMEZONE); definitions in services/policy.py:
  expected        employees on the books and active on D
  present         expected employees with a session dated D
  checked_in_now  open sessions right now (today only)
  completed       employees whose session dated D has a punch-out
  incomplete      sessions dated D closed without a punch-out
  not_yet_in      expected - present, while D is still in progress
  absent          expected - present, once D has ended (working days only)
  late            present employees who punched in after work start + grace (if configured)
  attendance_rate present / expected, working days only
  trend           the same counts for the 7 days ending on D
  recent_activity the latest punch events across all employees
"""

from datetime import date, timedelta

from fastapi import APIRouter, Depends, Query
from pymongo import DESCENDING
from pymongo.database import Database

from app.config import get_settings
from app.deps import get_database, require_admin
from app.errors import AppError
from app.schemas import DashboardSummary
from app.services.policy import Policy, close_stale_sessions, get_policy
from app.services.reporting import EMPLOYEE_FIELDS, is_expected, load_sessions
from app.utils_time import aware, local_today, utcnow

router = APIRouter(prefix="/dashboard", tags=["dashboard"])


def _day_counts(day: date, employees: list[dict], sessions: list[dict], policy: Policy) -> dict:
    day_str = day.isoformat()
    expected_ids = {e["_id"] for e in employees if is_expected(e, day)}
    todays = [s for s in sessions if s["punch_date"] == day_str]
    present_ids = {s["employee_id"] for s in todays}
    late = None
    if policy.work_start is not None and policy.is_working_day(day):
        late = len({s["employee_id"] for s in todays if (policy.late_minutes(aware(s["punch_in_at"])) or 0) > 0})
    working = policy.is_working_day(day)
    return {
        "expected_ids": expected_ids,
        "present_ids": present_ids,
        "sessions": todays,
        "late": late,
        "working_day": working,
        "rate": round(100 * len(present_ids & expected_ids) / len(expected_ids), 1) if working and expected_ids else None,
    }


def _activity(db: Database) -> list[dict]:
    items = []
    for doc in db.attendance.find({}).sort("updated_at", DESCENDING).limit(12):
        if doc.get("correction"):
            event, at = "corrected", doc["correction"]["at"]
        elif doc["status"] == "incomplete":
            event, at = "incomplete", doc.get("closed_as_incomplete_at") or doc["updated_at"]
        elif doc.get("punch_out_at"):
            event, at = "punch_out", doc["punch_out_at"]
        else:
            event, at = "punch_in", doc["punch_in_at"]
        items.append(
            {
                "attendance_id": str(doc["_id"]),
                "employee_id": str(doc["employee_id"]),
                "emp_code": doc["emp_code"],
                "employee_name": doc["employee_name"],
                "event": event,
                "at": aware(at),
            }
        )
    return items


@router.get("/summary", response_model=DashboardSummary)
def summary(
    day: str | None = Query(default=None, alias="date"),
    _admin: dict = Depends(require_admin),
    db: Database = Depends(get_database),
) -> dict:
    now = utcnow()
    policy = get_policy(db)
    close_stale_sessions(db, policy, now)
    today = local_today(now)
    if day:
        try:
            selected = date.fromisoformat(day)
        except ValueError:
            raise AppError(422, "INVALID_DATE", "Date must be in YYYY-MM-DD format.")
        if selected > today:
            raise AppError(422, "FUTURE_DATE", "Choose today or an earlier date.")
    else:
        selected = today

    employees = list(db.employees.find({}, EMPLOYEE_FIELDS))
    active = sum(1 for e in employees if e["status"] == "active")
    start = selected - timedelta(days=6)
    sessions = load_sessions(db, start, selected)

    counts = _day_counts(selected, employees, sessions, policy)
    expected_ids, present_ids = counts["expected_ids"], counts["present_ids"]
    present_expected = present_ids & expected_ids
    state = policy.day_state(selected, now)
    missing = len(expected_ids) - len(present_expected)
    working = state in ("in_progress", "ended")

    trend = []
    for offset in range(6, -1, -1):
        d = selected - timedelta(days=offset)
        c = _day_counts(d, employees, sessions, policy)
        trend.append(
            {
                "date": d.isoformat(),
                "expected": len(c["expected_ids"]) if c["working_day"] else 0,
                "present": len(c["present_ids"]),
                "late": c["late"],
                "rate": c["rate"],
                "working_day": c["working_day"],
            }
        )

    return {
        "timezone": get_settings().app_timezone,
        "today": today.isoformat(),
        "date": selected.isoformat(),
        "day_state": state,
        "holiday_name": policy.holiday_name(selected),
        "total_employees": len(employees),
        "active_employees": active,
        "inactive_employees": len(employees) - active,
        "active_with_face": db.employees.count_documents({"status": "active", "has_face": True}),
        "expected": len(expected_ids) if working else 0,
        "present": len(present_ids),
        "checked_in_now": db.attendance.count_documents({"status": "open"}) if selected == today else None,
        "completed": len({s["employee_id"] for s in counts["sessions"] if s["status"] == "completed"}),
        "incomplete": sum(1 for s in counts["sessions"] if s["status"] == "incomplete"),
        "not_yet_in": missing if state == "in_progress" else None,
        "absent": missing if state == "ended" else None,
        "late": counts["late"],
        "attendance_rate": counts["rate"],
        "late_tracking": policy.work_start is not None,
        "trend": trend,
        "recent_activity": _activity(db),
    }
