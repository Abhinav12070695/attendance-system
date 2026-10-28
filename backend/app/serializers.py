"""Convert MongoDB documents into API response dictionaries.

Internal fields (password_hash, token_version, aadhaar_hash, face embeddings, session
tokens) are never copied into responses."""

from datetime import datetime, timezone
from typing import TYPE_CHECKING, Any, Optional

from bson import ObjectId
from bson.errors import InvalidId

from app.errors import AppError

if TYPE_CHECKING:
    from app.services.policy import Policy


def parse_object_id(value: str) -> ObjectId:
    try:
        return ObjectId(value)
    except (InvalidId, TypeError):
        raise AppError(404, "NOT_FOUND", "The requested record was not found.")


def to_utc(value: Optional[datetime]) -> Optional[datetime]:
    if value is None:
        return None
    if value.tzinfo is None:  # defensive: treat naive values as UTC
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def employee_ref(doc: Optional[dict]) -> Optional[dict[str, Any]]:
    if not doc:
        return None
    return {"id": str(doc["_id"]), "emp_code": doc["emp_code"], "name": doc["name"], "status": doc["status"]}


def user_out(doc: dict, employee: Optional[dict] = None) -> dict[str, Any]:
    return {
        "id": str(doc["_id"]),
        "username": doc["username"],
        "full_name": doc["full_name"],
        "email": doc.get("email"),
        "role": doc["role"],
        "is_active": bool(doc["is_active"]),
        "employee": employee_ref(employee),
        "created_at": to_utc(doc["created_at"]),
        "last_login_at": to_utc(doc.get("last_login_at")),
    }


def employee_out(doc: dict, account: Optional[dict] = None) -> dict[str, Any]:
    last4 = doc.get("aadhaar_last4")
    return {
        "id": str(doc["_id"]),
        "emp_code": doc["emp_code"],
        "name": doc["name"],
        "status": doc["status"],
        "aadhaar_masked": f"XXXX XXXX {last4}" if last4 else None,
        "has_photo": bool(doc.get("has_photo")),
        "has_face": bool(doc.get("has_face")),
        "face_registered_at": to_utc(doc.get("face_registered_at")),
        "account": (
            {"id": str(account["_id"]), "username": account["username"], "is_active": bool(account["is_active"])}
            if account
            else None
        ),
        "created_at": to_utc(doc["created_at"]),
        "updated_at": to_utc(doc["updated_at"]),
        "deactivated_at": to_utc(doc.get("deactivated_at")),
    }


def _verification_out(doc: Optional[dict]) -> Optional[dict[str, Any]]:
    if not doc:
        return None
    return {
        "model": doc["model"],
        "metric": doc["metric"],
        "distance": doc["distance"],
        "threshold": doc["threshold"],
        "verified": doc["verified"],
        "liveness_checked": bool(doc.get("liveness_checked", False)),
        "at": to_utc(doc["at"]),
    }


def _correction_out(doc: Optional[dict]) -> Optional[dict[str, Any]]:
    if not doc:
        return None
    return {
        "by_name": doc["by_name"],
        "at": to_utc(doc["at"]),
        "note": doc["note"],
        "previous_status": doc["previous_status"],
    }


def attendance_out(doc: dict, policy: "Optional[Policy]" = None) -> dict[str, Any]:
    punch_in = to_utc(doc["punch_in_at"])
    punch_out = to_utc(doc.get("punch_out_at"))
    duration = int((punch_out - punch_in).total_seconds() // 60) if punch_out else None
    return {
        "id": str(doc["_id"]),
        "employee_id": str(doc["employee_id"]),
        "emp_code": doc["emp_code"],
        "employee_name": doc["employee_name"],
        "punch_date": doc["punch_date"],
        "status": doc["status"],
        "punch_in_at": punch_in,
        "punch_out_at": punch_out,
        "duration_minutes": duration,
        "late_minutes": policy.late_minutes(punch_in) if policy else None,
        "punch_in_verification": _verification_out(doc.get("punch_in_verification")),
        "punch_out_verification": _verification_out(doc.get("punch_out_verification")),
        "correction": _correction_out(doc.get("correction")),
    }


def accounts_for(db: Any, employee_ids: list[ObjectId]) -> dict[ObjectId, dict]:
    """Linked sign-in accounts for a page of employees, in one query."""
    if not employee_ids:
        return {}
    cursor = db.users.find({"employee_id": {"$in": employee_ids}}, {"username": 1, "is_active": 1, "employee_id": 1})
    return {u["employee_id"]: u for u in cursor}
