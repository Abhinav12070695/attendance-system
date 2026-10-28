"""Self-service for employees: their own status, punches, history and monthly summary.

The employee is always the one linked to the signed-in account (see deps.get_current_employee);
no endpoint here accepts an employee ID from the client."""

from typing import Literal

from fastapi import APIRouter, Depends, File, Form, Query, Request, UploadFile
from pymongo import DESCENDING
from pymongo.database import Database

from app.deps import get_current_employee, get_database
from app.ratelimit import get_punch_limiter
from app.schemas import AttendanceDayStatus, AttendanceList, MonthSummary, PunchResult
from app.serializers import accounts_for, attendance_out
from app.services import idempotency
from app.services.attendance import day_status, punch
from app.services.face import FaceEngine, get_face_engine
from app.services.images import decode_image, read_upload, to_array
from app.services.policy import close_stale_sessions, get_policy
from app.services.reporting import load_sessions, month_bounds, summarize
from app.routers.attendance import parse_date
from app.errors import AppError
from app.utils_time import local_today

router = APIRouter(prefix="/me", tags=["self-service"])


@router.get("/attendance/status", response_model=AttendanceDayStatus)
def my_status(
    current: tuple[dict, dict] = Depends(get_current_employee),
    db: Database = Depends(get_database),
) -> dict:
    user, employee = current
    return day_status(db, employee, accounts_for(db, [employee["_id"]]).get(employee["_id"]))


@router.post("/attendance/punch", response_model=PunchResult)
def my_punch(
    request: Request,
    action: Literal["punch_in", "punch_out"] = Form(...),
    image: UploadFile = File(...),
    current: tuple[dict, dict] = Depends(get_current_employee),
    db: Database = Depends(get_database),
    engine: FaceEngine = Depends(get_face_engine),
) -> dict:
    user, employee = current
    get_punch_limiter().check(f"punch:{user['_id']}", "Too many attempts. Wait a minute and try again.")
    data = read_upload(image)
    guard = idempotency.Guard(db, request, user, "self-punch", idempotency.fingerprint(action, employee["_id"], image=data))

    def work() -> dict:
        rgb = to_array(decode_image(data))
        document, message, policy = punch(db, employee["_id"], action, rgb, engine)
        return {"action": action, "attendance": attendance_out(document, policy), "message": message}

    return idempotency.run(guard, work, PunchResult)


@router.get("/attendance", response_model=AttendanceList)
def my_history(
    date_from: str | None = Query(default=None, alias="from"),
    date_to: str | None = Query(default=None, alias="to"),
    status: str | None = Query(default=None, pattern="^(open|completed|incomplete)$"),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    current: tuple[dict, dict] = Depends(get_current_employee),
    db: Database = Depends(get_database),
) -> dict:
    _user, employee = current
    policy = get_policy(db)
    close_stale_sessions(db, policy)
    query: dict = {"employee_id": employee["_id"]}
    start, end = parse_date(date_from, "From date"), parse_date(date_to, "To date")
    if start and end and start > end:
        raise AppError(422, "INVALID_RANGE", "The 'from' date must be on or before the 'to' date.")
    if start or end:
        query["punch_date"] = {k: v for k, v in (("$gte", start), ("$lte", end)) if v}
    if status:
        query["status"] = status
    total = db.attendance.count_documents(query)
    cursor = db.attendance.find(query).sort("punch_in_at", DESCENDING).skip((page - 1) * page_size).limit(page_size)
    return {"items": [attendance_out(d, policy) for d in cursor], "total": total, "page": page, "page_size": page_size}


@router.get("/attendance/summary", response_model=MonthSummary)
def my_month(
    month: str | None = Query(default=None, pattern=r"^\d{4}-\d{2}$"),
    current: tuple[dict, dict] = Depends(get_current_employee),
    db: Database = Depends(get_database),
) -> dict:
    _user, employee = current
    month = month or local_today().strftime("%Y-%m")
    first, last = month_bounds(month)
    policy = get_policy(db)
    close_stale_sessions(db, policy)
    sessions = load_sessions(db, first, last, [employee["_id"]])
    figures = summarize(employee, sessions, policy, first, last)
    figures.pop("attendance_rate", None)
    return {"month": month, **figures}
