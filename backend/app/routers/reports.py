"""Monthly attendance report per employee (administrators). Definitions: services/policy.py."""

import re
from collections.abc import Iterator

from fastapi import APIRouter, Depends, Query
from fastapi.responses import StreamingResponse
from pymongo.database import Database

from app.deps import get_database, require_admin
from app.routers.attendance import csv_stream
from app.schemas import MonthlyReport
from app.services.policy import close_stale_sessions, get_policy
from app.services.reporting import EMPLOYEE_FIELDS, group_sessions, is_expected, load_sessions, month_bounds, summarize
from app.utils_time import local_today

router = APIRouter(prefix="/reports", tags=["reports"])

MONTH_PATTERN = r"^\d{4}-\d{2}$"


def _rows(db: Database, month: str, search: str) -> tuple[list[dict], dict, str, bool]:
    first, last = month_bounds(month)
    today = local_today()
    through = min(last, today)
    policy = get_policy(db)
    close_stale_sessions(db, policy)

    query: dict = {}
    if search.strip():
        pattern = re.escape(search.strip())
        query["$or"] = [{"emp_code": {"$regex": pattern, "$options": "i"}}, {"name": {"$regex": pattern, "$options": "i"}}]
    employees = list(db.employees.find(query, EMPLOYEE_FIELDS).sort("emp_code", 1))
    sessions = group_sessions(load_sessions(db, first, last, [e["_id"] for e in employees])) if first <= today else {}

    rows = []
    for employee in employees:
        own = sessions.get(employee["_id"], [])
        # Leave out people who were not on the books during the month and have no records.
        on_books = first <= today and any(is_expected(employee, first.replace(day=d)) for d in range(1, through.day + 1))
        if not own and not on_books:
            continue
        figures = summarize(employee, own, policy, first, last)
        rows.append({
            "employee_id": str(employee["_id"]),
            "emp_code": employee["emp_code"],
            "name": employee["name"],
            "status": employee["status"],
            **figures,
        })

    tracked = policy.work_start is not None
    total_minutes = sum(r["total_minutes"] for r in rows)
    working = sum(r["working_days"] for r in rows)
    present = sum(r["present_days"] for r in rows)
    absent = sum(r["absent_days"] for r in rows)
    rated = [r for r in rows if r["attendance_rate"] is not None]
    totals = {
        "employee_id": "",
        "emp_code": "",
        "name": "All employees",
        "status": "active",
        "working_days": working,
        "present_days": present,
        "absent_days": absent,
        "incomplete_days": sum(r["incomplete_days"] for r in rows),
        "late_days": sum(r["late_days"] or 0 for r in rows) if tracked else None,
        "total_minutes": total_minutes,
        "average_minutes": None,
        "attendance_rate": round(sum(r["attendance_rate"] for r in rated) / len(rated), 1) if rated else None,
    }
    return rows, totals, through.isoformat(), tracked


@router.get("/monthly", response_model=MonthlyReport)
def monthly_report(
    month: str | None = Query(default=None, pattern=MONTH_PATTERN),
    search: str = Query(default="", max_length=64),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=25, ge=1, le=100),
    _admin: dict = Depends(require_admin),
    db: Database = Depends(get_database),
) -> dict:
    month = month or local_today().strftime("%Y-%m")
    rows, totals, through, tracked = _rows(db, month, search)
    start = (page - 1) * page_size
    return {
        "month": month,
        "through": through,
        "late_tracking": tracked,
        "items": rows[start:start + page_size],
        "totals": totals,
        "total": len(rows),
        "page": page,
        "page_size": page_size,
    }


@router.get("/monthly.csv")
def monthly_report_csv(
    month: str | None = Query(default=None, pattern=MONTH_PATTERN),
    search: str = Query(default="", max_length=64),
    _admin: dict = Depends(require_admin),
    db: Database = Depends(get_database),
) -> StreamingResponse:
    month = month or local_today().strftime("%Y-%m")
    rows, totals, through, tracked = _rows(db, month, search)
    header = [
        "Employee ID", "Employee Name", "Status", "Working days", "Present days", "Absent days",
        "Incomplete days", "Late days", "Total hours", "Average hours per completed day", "Attendance rate (%)",
    ]

    def hours(minutes: int | None) -> str:
        return f"{minutes / 60:.2f}" if minutes is not None else ""

    def lines() -> Iterator[list[object]]:
        for r in rows + [totals]:
            yield [
                r["emp_code"], r["name"], r["status"] if r["emp_code"] else "", r["working_days"], r["present_days"],
                r["absent_days"], r["incomplete_days"], r["late_days"] if tracked else "",
                hours(r["total_minutes"]), hours(r["average_minutes"]),
                r["attendance_rate"] if r["attendance_rate"] is not None else "",
            ]

    return StreamingResponse(
        csv_stream(header, lines()),
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="attendance-report-{month}-through-{through}.csv"'},
    )
