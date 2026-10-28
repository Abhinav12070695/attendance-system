"""Audit trail of administrative actions.

Entries name the actor and the affected record but never contain passwords, Aadhaar
numbers, face images or embeddings."""

from typing import Any

from bson import ObjectId
from pymongo.database import Database

from app.utils_time import utcnow


def record(
    db: Database,
    actor: dict | None,
    action: str,
    summary: str,
    target_type: str | None = None,
    target_id: ObjectId | str | None = None,
) -> None:
    entry: dict[str, Any] = {
        "at": utcnow(),
        "actor_id": actor["_id"] if actor else None,
        "actor_name": (actor.get("full_name") or actor.get("username")) if actor else "System",
        "action": action,
        "summary": summary[:300],
        "target_type": target_type,
        "target_id": str(target_id) if target_id is not None else None,
    }
    db.audit_logs.insert_one(entry)
