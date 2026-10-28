import logging

import jwt
from bson import ObjectId
from bson.errors import InvalidId
from fastapi import Depends
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pymongo.database import Database
from pymongo.errors import OperationFailure

from app.db import ensure_indexes, get_db
from app.errors import AppError
from app.security import decode_access_token
from app.services.sessions import session_is_active

_bearer = HTTPBearer(auto_error=False)
logger = logging.getLogger(__name__)


def get_database() -> Database:
    try:
        ensure_indexes()
    except OperationFailure as exc:
        # Connected, but the unique indexes cannot be built (e.g. duplicate data already stored).
        # Fail closed: without them duplicate attendance could be recorded.
        logger.error("Index creation failed (%s); refusing requests.", (exc.details or {}).get("codeName", exc.code))
        raise AppError(
            503,
            "DB_SETUP_INCOMPLETE",
            "The database is not fully set up. An administrator should run scripts/init_db.py.",
        ) from None
    return get_db()


def get_current_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(_bearer),
    db: Database = Depends(get_database),
) -> dict:
    if credentials is None or credentials.scheme.lower() != "bearer":
        raise AppError(401, "NOT_AUTHENTICATED", "Please sign in to continue.")
    try:
        payload = decode_access_token(credentials.credentials)
    except jwt.ExpiredSignatureError:
        raise AppError(401, "SESSION_EXPIRED", "Your session has expired. Please sign in again.")
    except jwt.InvalidTokenError:
        raise AppError(401, "INVALID_TOKEN", "Your session is invalid. Please sign in again.")

    try:
        user_oid = ObjectId(payload["sub"])
    except (InvalidId, KeyError, TypeError):
        raise AppError(401, "INVALID_TOKEN", "Your session is invalid. Please sign in again.")

    user = db.users.find_one({"_id": user_oid})
    # Revocation: deactivation, role change and password change bump token_version;
    # logout revokes the sign-in session the token belongs to.
    if (
        not user
        or not user.get("is_active")
        or user.get("token_version") != payload.get("tv")
        or not session_is_active(db, str(payload.get("sid")))
    ):
        raise AppError(401, "SESSION_REVOKED", "Your session is no longer valid. Please sign in again.")
    user["_session_id"] = payload.get("sid")
    return user


def require_admin(user: dict = Depends(get_current_user)) -> dict:
    if user["role"] != "admin":
        raise AppError(403, "FORBIDDEN", "Administrator access is required for this action.")
    return user


def get_current_employee(
    user: dict = Depends(get_current_user),
    db: Database = Depends(get_database),
) -> tuple[dict, dict]:
    """The employee record linked to the signed-in account. The employee is always taken from
    the account on the server, never from the request, so nobody can act for someone else."""
    employee_id = user.get("employee_id")
    if not employee_id:
        raise AppError(
            403,
            "NO_EMPLOYEE_LINK",
            "Your account is not linked to an employee record. Ask an administrator to link it.",
        )
    employee = db.employees.find_one({"_id": employee_id})
    if employee is None:
        raise AppError(403, "NO_EMPLOYEE_LINK", "The employee record linked to your account no longer exists.")
    return user, employee
