"""Idempotent punch requests.

Clients send an `Idempotency-Key` header (8-100 letters, digits, '-' or '_'; the web app uses a
random UUID per capture). The key is scoped to the signed-in account and the endpoint. The
first request with a key is processed and its response stored; a retry with the same key (for
example after a network timeout) gets the stored response instead of punching again. Reusing a
key for a different request (different action, mode, employee or photo) is rejected.

Records expire after IDEMPOTENCY_RETENTION_HOURS (TTL index). If a request fails before
anything is written (bad photo, no face, server error), its key is released so the same key can
be retried. The key is optional: requests without one are processed normally, and duplicate
punches are still prevented by the database constraints."""

import hashlib
import logging
import re
from collections.abc import Callable
from datetime import timedelta
from typing import Any

from fastapi import Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from pymongo.database import Database
from pymongo.errors import DuplicateKeyError, PyMongoError

from app.config import get_settings
from app.errors import AppError
from app.utils_time import aware, utcnow

HEADER = "idempotency-key"
KEY_RE = re.compile(r"^[A-Za-z0-9_-]{8,100}$")
STALE_IN_PROGRESS = timedelta(minutes=2)

logger = logging.getLogger(__name__)


def fingerprint(*parts: Any, image: bytes) -> str:
    digest = hashlib.sha256()
    for part in parts:
        digest.update(str(part).encode("utf-8") + b"\x1f")
    digest.update(hashlib.sha256(image).digest())
    return digest.hexdigest()


class Guard:
    """begin() -> stored response or None; then complete() or release()."""

    def __init__(self, db: Database, request: Request, user: dict, scope: str, request_hash: str):
        self.db = db
        self.request_hash = request_hash
        raw = request.headers.get(HEADER)
        self.key = None
        if raw is not None:
            raw = raw.strip()
            if not KEY_RE.match(raw):
                raise AppError(
                    422, "INVALID_IDEMPOTENCY_KEY", "Idempotency-Key must be 8-100 letters, digits, '-' or '_'."
                )
            self.key = f"{user['_id']}:{scope}:{raw}"

    def begin(self) -> JSONResponse | None:
        if self.key is None:
            return None
        now = utcnow()
        record = {
            "_id": self.key,
            "request_hash": self.request_hash,
            "state": "in_progress",
            "response": None,
            "created_at": now,
            "expires_at": now + timedelta(hours=get_settings().idempotency_retention_hours),
        }
        try:
            self.db.idempotency_keys.insert_one(record)
            return None
        except DuplicateKeyError:
            pass
        existing = self.db.idempotency_keys.find_one({"_id": self.key})
        if existing is None:  # expired between the insert and the read
            return self.begin()
        if existing["request_hash"] != self.request_hash:
            raise AppError(
                422,
                "IDEMPOTENCY_KEY_REUSED",
                "This request ID was already used for a different request. Take a new photo and try again.",
            )
        if existing["state"] == "completed":
            return JSONResponse(existing["response"], headers={"Idempotent-Replayed": "true"})
        if now - aware(existing["created_at"]) < STALE_IN_PROGRESS:
            raise AppError(409, "REQUEST_IN_PROGRESS", "This request is still being processed. Wait a moment.")
        # A previous attempt died mid-way: take it over.
        taken = self.db.idempotency_keys.find_one_and_update(
            {"_id": self.key, "state": "in_progress", "created_at": existing["created_at"]},
            {"$set": {"created_at": now}},
        )
        if taken is None:
            raise AppError(409, "REQUEST_IN_PROGRESS", "This request is still being processed. Wait a moment.")
        return None

    def complete(self, response: Any) -> Any:
        if self.key is not None:
            self.db.idempotency_keys.update_one(
                {"_id": self.key}, {"$set": {"state": "completed", "response": response}}
            )
        return response

    def release(self) -> None:
        if self.key is not None:
            self.db.idempotency_keys.delete_one({"_id": self.key, "state": "in_progress"})


def run(guard: Guard, work: Callable[[], Any], model: type[BaseModel]) -> Any:
    """Process once per key: replay a stored response, or run `work` and store its response.

    If `work` raises, the key is released so the client can retry with the same key; database
    constraints still stop a retry from punching twice if anything was written before the error.
    If storing the response fails, the result is still returned (it was committed) and the key
    is left in progress; it can be taken over after STALE_IN_PROGRESS."""
    replay = guard.begin()
    if replay is not None:
        return replay
    try:
        # Serialised exactly as the endpoint's response model would, so a replay is identical.
        result = model.model_validate(work()).model_dump(mode="json")
    except Exception:
        try:
            guard.release()
        except PyMongoError:
            logger.warning("Could not release an idempotency key after a failed request.")
        raise
    try:
        return guard.complete(result)
    except PyMongoError:
        logger.error("Could not store an idempotent response; returning the committed result anyway.")
        return result
