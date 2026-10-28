"""Sign-in sessions backed by rotating refresh tokens.

- Each sign-in creates a session document holding a SHA-256 hash of a random refresh token.
- The refresh token travels only in an HttpOnly cookie scoped to /api/auth.
- Every refresh ROTATES the token: the old session is marked replaced and a new one is
  created in the same family, with the same absolute expiry.
- Presenting an already-rotated token is treated as theft (token reuse) and revokes the
  whole family, except within a short grace window that covers two browser tabs refreshing
  at the same moment.
"""

from datetime import timedelta
from typing import Any

from bson import ObjectId
from pymongo.database import Database

from app.config import get_settings
from app.errors import AppError
from app.security import hash_refresh_token, new_refresh_token
from app.utils_time import aware, utcnow

REUSE_GRACE_SECONDS = 30


def create_session(db: Database, user: dict, user_agent: str = "", family_id: str | None = None,
                   expires_at: Any = None) -> tuple[dict, str]:
    now = utcnow()
    token = new_refresh_token()
    doc = {
        "user_id": user["_id"],
        "token_hash": hash_refresh_token(token),
        "family_id": family_id or ObjectId().binary.hex(),
        "created_at": now,
        "last_used_at": now,
        "expires_at": expires_at or now + timedelta(days=get_settings().refresh_token_days),
        "revoked_at": None,
        "rotated_at": None,
        "user_agent": (user_agent or "")[:200],
    }
    doc["_id"] = db.sessions.insert_one(doc).inserted_id
    return doc, token


def rotate_session(db: Database, token: str, user_agent: str = "") -> tuple[dict, dict, str]:
    """Exchange a refresh token for a new one. Returns (user, new_session, new_token)."""
    now = utcnow()
    session = db.sessions.find_one({"token_hash": hash_refresh_token(token)})
    if session is None:
        raise AppError(401, "SESSION_EXPIRED", "Your session has ended. Please sign in again.")

    if aware(session["expires_at"]) <= now:
        raise AppError(401, "SESSION_EXPIRED", "Your session has ended. Please sign in again.")

    if session.get("revoked_at") is not None:
        rotated_at = session.get("rotated_at")
        if rotated_at is not None:
            if now - aware(rotated_at) <= timedelta(seconds=REUSE_GRACE_SECONDS):
                # Another tab refreshed a moment ago; the browser already holds the new cookie.
                raise AppError(401, "REFRESH_RACE", "Session renewed in another tab. Retrying.")
            # An old token came back long after rotation: assume it was stolen.
            revoke_family(db, session["family_id"])
        raise AppError(401, "SESSION_REVOKED", "Your session is no longer valid. Please sign in again.")

    user = db.users.find_one({"_id": session["user_id"]})
    if not user or not user.get("is_active"):
        revoke_family(db, session["family_id"])
        raise AppError(401, "SESSION_REVOKED", "Your session is no longer valid. Please sign in again.")

    claimed = db.sessions.find_one_and_update(
        {"_id": session["_id"], "revoked_at": None},
        {"$set": {"revoked_at": now, "rotated_at": now, "last_used_at": now}},
    )
    if claimed is None:  # lost a race with a parallel refresh of the same token
        raise AppError(401, "REFRESH_RACE", "Session renewed in another tab. Retrying.")

    new_session, new_token = create_session(
        db, user, user_agent, family_id=session["family_id"], expires_at=session["expires_at"]
    )
    return user, new_session, new_token


def revoke_by_token(db: Database, token: str) -> None:
    session = db.sessions.find_one({"token_hash": hash_refresh_token(token)}, {"family_id": 1})
    if session:
        revoke_family(db, session["family_id"])


def revoke_family(db: Database, family_id: str) -> None:
    db.sessions.update_many({"family_id": family_id, "revoked_at": None}, {"$set": {"revoked_at": utcnow()}})


def revoke_user_sessions(db: Database, user_id: ObjectId, keep_family: str | None = None) -> None:
    query: dict = {"user_id": user_id, "revoked_at": None}
    if keep_family:
        query["family_id"] = {"$ne": keep_family}
    db.sessions.update_many(query, {"$set": {"revoked_at": utcnow()}})


def session_is_active(db: Database, session_id: str) -> bool:
    try:
        oid = ObjectId(session_id)
    except Exception:
        return False
    session = db.sessions.find_one({"_id": oid}, {"revoked_at": 1, "rotated_at": 1, "family_id": 1})
    if session is None:
        return False
    if session.get("revoked_at") is None:
        return True
    # A rotated (not revoked) session's access token stays valid until it expires: the family
    # is still alive. A logged-out or stolen-token family has no live member left.
    if session.get("rotated_at") is not None:
        return db.sessions.find_one({"family_id": session["family_id"], "revoked_at": None}, {"_id": 1}) is not None
    return False
