"""Shared calculations for the dashboard, reports and employee summaries.

All rules are defined in services/policy.py. Calculations load the employees and the
sessions of the requested period and aggregate them in Python; this is simple and exact
for organisations of up to a few thousand employees."""

from collections import defaultdict
from datetime import date, datetime, timedelta
from typing import Any, Iterable

from pymongo.database import Database

from app.services.policy import Policy
from app.utils_time import aware, local_today, to_local, utcnow

EMPLOYEE_FIELDS = {"emp_code": 1, "name": 1, "status": 1, "created_at": 1, "deactivated_at": 1}
SESSION_FIELDS = {"employee_id": 1, "punch_date": 1, "punch_in_at": 1, "punch_out_at": 1, "status": 1}


def days_between(start: date, end: date) -> list[date]:
    return [start + timedelta(days=i) for i in range((end - start).days + 1)] if end >= start else []


def is_expected(employee: dict, day: date) -> bool:
    """Was this employee on the books and active on `day`?

    Employees deactivated before deactivation dates were recorded (no deactivated_at) are
    treated as not expected, because the date they left is unknown."""
    if to_local(employee["created_at"]).date() > day:
        return False
    if employee["status"] == "active":
        return True
    deactivated = employee.get("deactivated_at")
    if deactivated is None or aware(deactivated) <= aware(employee["created_at"]) + timedelta(seconds=1):
        return False  # unknown leaving date, or registered as inactive (never active)
    return to_local(deactivated).date() >= day


def load_sessions(db: Database, start: date, end: date, employee_ids: Iterable[Any] | None = None) -> list[dict]:
    query: dict = {"punch_date": {"$gte": start.isoformat(), "$lte": end.isoformat()}}
    if employee_ids is not None:
        query["employee_id"] = {"$in": list(employee_ids)}
    return list(db.attendance.find(query, SESSION_FIELDS))


def session_minutes(session: dict) -> int:
    if session["status"] != "completed" or not session.get("punch_out_at"):
        return 0
    return int((aware(session["punch_out_at"]) - aware(session["punch_in_at"])).total_seconds() // 60)


def summarize(
    employee: dict,
    sessions: list[dict],
    policy: Policy,
    start: date,
    end: date,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Attendance figures for one employee over [start, end] (end is capped at today)."""
    now = now or utcnow()
    end = min(end, local_today(now))
    by_day: dict[str, dict] = {}
    for s in sessions:
        # One session per day by rule; for older data with several, keep the first.
        current = by_day.get(s["punch_date"])
        if current is None or aware(s["punch_in_at"]) < aware(current["punch_in_at"]):
            by_day[s["punch_date"]] = s

    working_days = absent = 0
    for day in days_between(start, end):
        if not policy.is_working_day(day) or not is_expected(employee, day):
            continue
        working_days += 1
        if day.isoformat() not in by_day and policy.day_has_ended(day, now):
            absent += 1

    present = len(by_day)
    incomplete = sum(1 for s in by_day.values() if s["status"] == "incomplete")
    total_minutes = sum(session_minutes(s) for s in sessions)
    completed = sum(1 for s in sessions if s["status"] == "completed")
    late: int | None = None
    if policy.work_start is not None:
        late = sum(1 for s in by_day.values() if (policy.late_minutes(aware(s["punch_in_at"])) or 0) > 0)
    # Rate = share of ENDED working days with a session (today in progress does not count).
    ended_working = sum(
        1
        for day in days_between(start, end)
        if policy.is_working_day(day) and is_expected(employee, day) and policy.day_has_ended(day, now)
    )
    present_on_ended = sum(
        1
        for d in by_day
        if policy.is_working_day(date.fromisoformat(d))
        and is_expected(employee, date.fromisoformat(d))
        and policy.day_has_ended(date.fromisoformat(d), now)
    )
    return {
        "working_days": working_days,
        "present_days": present,
        "absent_days": absent,
        "incomplete_days": incomplete,
        "late_days": late,
        "total_minutes": total_minutes,
        "average_minutes": round(total_minutes / completed) if completed else None,
        "attendance_rate": round(100 * present_on_ended / ended_working, 1) if ended_working else None,
    }


def month_bounds(month: str) -> tuple[date, date]:
    try:
        first = date.fromisoformat(f"{month}-01")
    except ValueError:
        from app.errors import AppError

        raise AppError(422, "INVALID_MONTH", "Month must be in YYYY-MM format.")
    next_month = (first.replace(day=28) + timedelta(days=4)).replace(day=1)
    return first, next_month - timedelta(days=1)


def group_sessions(sessions: list[dict]) -> dict[Any, list[dict]]:
    grouped: dict[Any, list[dict]] = defaultdict(list)
    for s in sessions:
        grouped[s["employee_id"]].append(s)
    return grouped
