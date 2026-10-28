"""Attendance policy (working days, hours, holidays) and the audit log."""

from fastapi import APIRouter, Depends, Query
from pymongo import DESCENDING
from pymongo.database import Database

from app.deps import get_database, require_admin
from app.schemas import AttendancePolicy, AttendancePolicyOut, AuditList
from app.services import audit
from app.services.policy import WEEKDAY_NAMES, get_policy, save_policy

router = APIRouter(tags=["settings"])


@router.get("/settings/attendance-policy", response_model=AttendancePolicyOut)
def read_policy(_admin: dict = Depends(require_admin), db: Database = Depends(get_database)) -> dict:
    return get_policy(db).to_public()


@router.put("/settings/attendance-policy", response_model=AttendancePolicyOut)
def update_policy(
    body: AttendancePolicy,
    admin: dict = Depends(require_admin),
    db: Database = Depends(get_database),
) -> dict:
    values = body.model_dump()
    values["holidays"] = [{"date": h["date"].isoformat(), "name": h["name"]} for h in values["holidays"]]
    policy = save_policy(db, values)
    days = ", ".join(WEEKDAY_NAMES[d] for d in policy.working_days)
    hours = (
        f"{values['work_start'] or 'no start'}-{values['work_end'] or 'no end'}"
        if values["work_start"] or values["work_end"]
        else "no fixed hours"
    )
    audit.record(
        db, admin, "settings.update",
        f"Attendance policy: {days}; {hours}; grace {policy.grace_minutes} min; "
        f"{len(policy.holidays)} holidays; incomplete after {policy.max_session_hours} h.",
        "settings", "attendance_policy",
    )
    return policy.to_public()


@router.get("/audit-logs", response_model=AuditList)
def audit_logs(
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=25, ge=1, le=100),
    action: str | None = Query(default=None, pattern=r"^[a-z_.]{2,40}$"),
    _admin: dict = Depends(require_admin),
    db: Database = Depends(get_database),
) -> dict:
    query: dict = {}
    if action:
        query["action"] = {"$regex": f"^{action}"}
    total = db.audit_logs.count_documents(query)
    cursor = db.audit_logs.find(query).sort("at", DESCENDING).skip((page - 1) * page_size).limit(page_size)
    items = [
        {
            "id": str(d["_id"]),
            "at": d["at"],
            "actor_name": d.get("actor_name") or "System",
            "action": d["action"],
            "summary": d["summary"],
            "target_type": d.get("target_type"),
            "target_id": d.get("target_id"),
        }
        for d in cursor
    ]
    return {"items": items, "total": total, "page": page, "page_size": page_size}
