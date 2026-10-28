"""Attendance records (administrators) and the shared punch station.

Employees use /api/me/... for their own attendance; everything here requires the
administrator role."""

import csv
import io
import logging
import re
import uuid
from collections.abc import Iterator
from datetime import date, datetime
from typing import Literal

from fastapi import APIRouter, Depends, File, Form, Query, Request, UploadFile
from fastapi.responses import StreamingResponse
from pymongo import ASCENDING, DESCENDING
from pymongo.database import Database
from pymongo.errors import PyMongoError

from app.config import get_settings
from app.deps import get_database, require_admin
from app.errors import AppError
from app.ratelimit import get_punch_limiter
from app.schemas import (
    AttendanceDayStatus,
    AttendanceList,
    AttendancePublic,
    CaptureResult,
    CorrectionRequest,
    DetectResult,
    PunchResult,
)
from app.serializers import accounts_for, attendance_out, parse_object_id
from app.services import audit, idempotency
from app.services.attendance import correct_session, day_status, punch
from app.services.face import FaceEngine, get_face_engine
from app.services.group_attendance import detect_preview, process_capture
from app.services.images import decode_image, read_upload, to_array
from app.services.policy import Policy, close_stale_sessions, get_policy
from app.utils_time import local_date_str, local_timezone

router = APIRouter(prefix="/attendance", tags=["attendance"])
logger = logging.getLogger(__name__)

EXPORT_ROW_LIMIT = 10_000
CSV_FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")
SORTS = {
    "punch_in_at": "punch_in_at",
    "punch_date": "punch_date",
    "emp_code": "emp_code",
    "employee_name": "employee_name",
}
STATUS_PATTERN = "^(open|completed|incomplete|corrected)$"


def parse_date(value: str | None, label: str) -> str | None:
    if not value:
        return None
    try:
        return date.fromisoformat(value).isoformat()
    except ValueError:
        raise AppError(422, "INVALID_DATE", f"{label} must be a date in YYYY-MM-DD format.")


def build_filter(search: str, date_from: str | None, date_to: str | None, status: str | None) -> dict:
    query: dict = {}
    if search.strip():
        pattern = re.escape(search.strip())
        query["$or"] = [
            {"emp_code": {"$regex": pattern, "$options": "i"}},
            {"employee_name": {"$regex": pattern, "$options": "i"}},
        ]
    start = parse_date(date_from, "From date")
    end = parse_date(date_to, "To date")
    if start and end and start > end:
        raise AppError(422, "INVALID_RANGE", "The 'from' date must be on or before the 'to' date.")
    if start or end:
        query["punch_date"] = {}
        if start:
            query["punch_date"]["$gte"] = start
        if end:
            query["punch_date"]["$lte"] = end
    if status in ("open", "completed", "incomplete"):
        query["status"] = status
    elif status == "corrected":
        query["correction"] = {"$type": "object"}
    return query


def _prepare(db: Database) -> Policy:
    policy = get_policy(db)
    close_stale_sessions(db, policy)
    return policy


LIMIT_MSG = "Too many attempts. Wait a minute and try again."


@router.post("/punch", response_model=PunchResult)
def punch_station(
    request: Request,
    employee_id: str = Form(...),
    action: Literal["punch_in", "punch_out"] = Form(...),
    image: UploadFile = File(...),
    admin: dict = Depends(require_admin),
    db: Database = Depends(get_database),
    engine: FaceEngine = Depends(get_face_engine),
) -> dict:
    """Shared punch station operated by an administrator, one chosen employee (1:1 check)."""
    get_punch_limiter().check(f"punch:{admin['_id']}", LIMIT_MSG)
    oid = parse_object_id(employee_id)
    data = read_upload(image)
    guard = idempotency.Guard(
        db, request, admin, "station-punch", idempotency.fingerprint(action, oid, image=data)
    )

    def work() -> dict:
        rgb = to_array(decode_image(data))
        document, message, policy = punch(db, oid, action, rgb, engine)
        return {"action": action, "attendance": attendance_out(document, policy), "message": message}

    return idempotency.run(guard, work, PunchResult)


@router.post("/capture/detect", response_model=DetectResult)
def capture_detect(
    image: UploadFile = File(...),
    admin: dict = Depends(require_admin),
    engine: FaceEngine = Depends(get_face_engine),
) -> dict:
    """Face boxes for the preview (Face 1, Face 2, ...). Detection only: nobody is identified
    and nothing is stored. Shares the punch rate limit."""
    get_punch_limiter().check(f"punch:{admin['_id']}", LIMIT_MSG)
    rgb = to_array(decode_image(read_upload(image)))
    return {"request_id": uuid.uuid4().hex, **detect_preview(engine, rgb)}


@router.post("/capture", response_model=CaptureResult)
def capture(
    request: Request,
    action: Literal["punch_in", "punch_out"] = Form(...),
    mode: Literal["single", "multi"] = Form(default="multi"),
    image: UploadFile = File(...),
    admin: dict = Depends(require_admin),
    db: Database = Depends(get_database),
    engine: FaceEngine = Depends(get_face_engine),
) -> dict:
    """Punch station without choosing an employee: every face in the photo is identified
    against the registered employees (1:N) and each identified, eligible employee is punched
    independently. See services/group_attendance.py and docs/ARCHITECTURE.md."""
    get_punch_limiter().check(f"punch:{admin['_id']}", LIMIT_MSG)
    data = read_upload(image)
    guard = idempotency.Guard(db, request, admin, "station-capture", idempotency.fingerprint(action, mode, image=data))

    def work() -> dict:
        rgb = to_array(decode_image(data))
        result = process_capture(db, engine, rgb, action, mode)
        if result["summary"]["recorded"]:
            codes = ", ".join(r["emp_code"] for r in result["results"] if r["status"] == "verified_and_recorded")
            try:
                audit.record(
                    db, admin, "attendance.capture",
                    f"{'Punch-in' if action == 'punch_in' else 'Punch-out'} by camera ({mode}) for {codes}; "
                    f"{result['faces_detected']} face(s) in photo",
                    "attendance", None,
                )
            except PyMongoError:
                # The punches are committed; a missing audit line must not report them as failed.
                logger.error("Could not write the audit entry for a camera capture.")
        return result

    return idempotency.run(guard, work, CaptureResult)


@router.get("/employee/{employee_id}/status", response_model=AttendanceDayStatus)
def employee_status(
    employee_id: str,
    _admin: dict = Depends(require_admin),
    db: Database = Depends(get_database),
) -> dict:
    oid = parse_object_id(employee_id)
    employee = db.employees.find_one({"_id": oid})
    if employee is None:
        raise AppError(404, "EMPLOYEE_NOT_FOUND", "Employee not found.")
    return day_status(db, employee, accounts_for(db, [oid]).get(oid))


@router.get("", response_model=AttendanceList)
def list_attendance(
    search: str = Query(default="", max_length=64),
    date_from: str | None = Query(default=None, alias="from"),
    date_to: str | None = Query(default=None, alias="to"),
    status: str | None = Query(default=None, pattern=STATUS_PATTERN),
    employee_id: str | None = Query(default=None),
    sort: str = Query(default="punch_in_at", pattern="^(punch_in_at|punch_date|emp_code|employee_name)$"),
    order: str = Query(default="desc", pattern="^(asc|desc)$"),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    _admin: dict = Depends(require_admin),
    db: Database = Depends(get_database),
) -> dict:
    policy = _prepare(db)
    query = build_filter(search, date_from, date_to, status)
    if employee_id:
        query["employee_id"] = parse_object_id(employee_id)
    total = db.attendance.count_documents(query)
    direction = DESCENDING if order == "desc" else ASCENDING
    sort_spec = [(SORTS[sort], direction)]
    if sort != "punch_in_at":
        sort_spec.append(("punch_in_at", DESCENDING))
    cursor = db.attendance.find(query).sort(sort_spec).skip((page - 1) * page_size).limit(page_size)
    return {
        "items": [attendance_out(d, policy) for d in cursor],
        "total": total,
        "page": page,
        "page_size": page_size,
    }


@router.post("/{attendance_id}/correct", response_model=AttendancePublic)
def correct_attendance(
    attendance_id: str,
    body: CorrectionRequest,
    admin: dict = Depends(require_admin),
    db: Database = Depends(get_database),
) -> dict:
    """Record a missing punch-out for an open or incomplete session, with a note."""
    policy = _prepare(db)
    updated = correct_session(db, parse_object_id(attendance_id), body.punch_out_at, body.note, admin)
    audit.record(
        db, admin, "attendance.correct",
        f"Set punch-out for {updated['emp_code']} on {updated['punch_date']}: {body.note}",
        "attendance", updated["_id"],
    )
    return attendance_out(updated, policy)


def csv_safe(value: object) -> str:
    """Neutralise spreadsheet formula injection by prefixing risky cells with an apostrophe."""
    text = "" if value is None else str(value)
    return "'" + text if text.startswith(CSV_FORMULA_PREFIXES) else text


def local_stamp(value: datetime | None) -> str:
    """Timestamp in the business timezone, e.g. 2026-10-17 09:05:12 +05:30."""
    return value.astimezone(local_timezone()).strftime("%Y-%m-%d %H:%M:%S %z") if value else ""


def csv_stream(header: list[str], rows: Iterator[list[object]]) -> Iterator[str]:
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow(header)
    yield buffer.getvalue()
    for row in rows:
        buffer.seek(0)
        buffer.truncate(0)
        writer.writerow([csv_safe(v) for v in row])
        yield buffer.getvalue()


STATUS_LABELS = {"open": "On shift", "completed": "Completed", "incomplete": "Incomplete (no punch-out)"}


@router.get("/export.csv")
def export_csv(
    search: str = Query(default="", max_length=64),
    date_from: str | None = Query(default=None, alias="from"),
    date_to: str | None = Query(default=None, alias="to"),
    status: str | None = Query(default=None, pattern=STATUS_PATTERN),
    _admin: dict = Depends(require_admin),
    db: Database = Depends(get_database),
) -> StreamingResponse:
    """The records matching the current filters, oldest first (at most 10,000 rows)."""
    policy = _prepare(db)
    query = build_filter(search, date_from, date_to, status)
    cursor = db.attendance.find(query).sort("punch_in_at", ASCENDING).limit(EXPORT_ROW_LIMIT)
    tz = get_settings().app_timezone
    header = [
        "Employee ID", "Employee Name", "Date", "Status",
        f"Punch In ({tz})", f"Punch Out ({tz})", "Duration (min)", "Late (min)", "Corrected", "Correction note",
    ]

    def rows() -> Iterator[list[object]]:
        for doc in cursor:
            out = attendance_out(doc, policy)
            late = out["late_minutes"]
            yield [
                out["emp_code"],
                out["employee_name"],
                out["punch_date"],
                STATUS_LABELS.get(out["status"], out["status"]),
                local_stamp(out["punch_in_at"]),
                local_stamp(out["punch_out_at"]),
                out["duration_minutes"] if out["duration_minutes"] is not None else "",
                late if late else ("0" if late == 0 else ""),
                "Yes" if out["correction"] else "No",
                out["correction"]["note"] if out["correction"] else "",
            ]

    filename = f"attendance-{local_date_str()}.csv"
    return StreamingResponse(
        csv_stream(header, rows()),
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )
