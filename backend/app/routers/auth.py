"""Sign-in, first-run setup, session refresh, logout and password change.

Tokens:
  - Access token: short-lived JWT returned in the JSON body. The web app keeps it in memory
    only and sends it in the Authorization header.
  - Refresh token: random value in an HttpOnly, SameSite=Strict cookie limited to /api/auth.
    JavaScript cannot read it. /auth/refresh exchanges it (with rotation) for a new pair.

CSRF: the cookie is only accepted by /auth/refresh and /auth/logout, which also require the
custom header "X-Requested-With: fetch". Browsers do not let another site add custom
headers without a CORS preflight, which CORS_ORIGINS does not allow for foreign origins,
and SameSite=Strict stops the cookie being sent from other sites at all."""

from datetime import timedelta
from functools import lru_cache

from fastapi import APIRouter, Depends, Request, Response
from fastapi.responses import JSONResponse
from pymongo.database import Database
from pymongo.errors import DuplicateKeyError

from app.config import get_settings
from app.deps import get_current_user, get_database
from app.errors import AppError
from app.ratelimit import get_login_limiter, get_refresh_limiter
from app.schemas import ChangePasswordRequest, LoginRequest, SetupRequest, TokenResponse, UserPublic
from app.security import create_access_token, hash_password, verify_password
from app.serializers import user_out
from app.services import audit
from app.services.sessions import create_session, revoke_by_token, revoke_user_sessions, rotate_session
from app.utils_time import utcnow

router = APIRouter(prefix="/auth", tags=["auth"])

SETUP_MARKER_ID = "initial_admin_setup"
SETUP_LEASE_SECONDS = 120
REFRESH_COOKIE = "fa_refresh"
COOKIE_PATH = "/api/auth"
CSRF_HEADER = "x-requested-with"


@lru_cache
def _dummy_hash() -> str:
    # Used to spend the same time on unknown usernames as on real ones (prevents user enumeration by timing).
    return hash_password("placeholder-password-not-used")


def _client_ip(request: Request) -> str:
    return request.client.host if request.client else "unknown"


def _require_csrf_header(request: Request) -> None:
    if request.headers.get(CSRF_HEADER, "").lower() != "fetch":
        raise AppError(403, "CSRF_CHECK_FAILED", "This request must come from the web app.")


def _set_refresh_cookie(response: Response, token: str, session: dict) -> None:
    max_age = int((session["expires_at"] - utcnow()).total_seconds())
    response.set_cookie(
        REFRESH_COOKIE,
        token,
        max_age=max(max_age, 0),
        path=COOKIE_PATH,
        httponly=True,
        secure=get_settings().cookie_secure,
        samesite="strict",
    )


def _clear_refresh_cookie(response: Response) -> None:
    response.delete_cookie(
        REFRESH_COOKIE, path=COOKIE_PATH, httponly=True, secure=get_settings().cookie_secure, samesite="strict"
    )


def _user_public(db: Database, user: dict) -> dict:
    employee = db.employees.find_one({"_id": user["employee_id"]}) if user.get("employee_id") else None
    return user_out(user, employee)


def _token_body(db: Database, user: dict, session_id: str) -> dict:
    token, ttl = create_access_token(str(user["_id"]), user["role"], user["token_version"], session_id)
    return {"access_token": token, "token_type": "bearer", "expires_in": ttl, "user": _user_public(db, user)}


def _start_session(db: Database, user: dict, request: Request, response: Response) -> dict:
    session, refresh_token = create_session(db, user, request.headers.get("user-agent", ""))
    _set_refresh_cookie(response, refresh_token, session)
    return _token_body(db, user, str(session["_id"]))


def _claim_setup(db: Database) -> None:
    """Atomically claim first-run setup so two simultaneous requests cannot both create an admin.

    A claim left behind by an attempt that crashed before creating the admin would otherwise
    block setup forever, so a claim older than SETUP_LEASE_SECONDS can be taken over."""
    now = utcnow()
    try:
        db.settings.insert_one({"_id": SETUP_MARKER_ID, "claimed_at": now})
        return
    except DuplicateKeyError:
        pass
    reclaimed = db.settings.find_one_and_update(
        {"_id": SETUP_MARKER_ID, "claimed_at": {"$lt": now - timedelta(seconds=SETUP_LEASE_SECONDS)}},
        {"$set": {"claimed_at": now}},
    )
    if reclaimed is None:
        raise AppError(409, "SETUP_IN_PROGRESS", "Setup is already being completed. Wait a moment, then reload.")


@router.get("/setup-status")
def setup_status(db: Database = Depends(get_database)) -> dict:
    return {"setup_required": db.users.find_one({"role": "admin"}, {"_id": 1}) is None}


@router.post("/setup", response_model=TokenResponse, status_code=201)
def first_run_setup(
    body: SetupRequest, request: Request, response: Response, db: Database = Depends(get_database)
) -> dict:
    """Create the first administrator. Allowed only while no administrator exists."""
    if db.users.find_one({"role": "admin"}, {"_id": 1}) is not None:
        raise AppError(409, "SETUP_COMPLETE", "An administrator already exists. Please sign in.")

    _claim_setup(db)

    now = utcnow()
    try:
        result = db.users.insert_one(
            {
                "username": body.username,
                "full_name": body.full_name,
                "email": None,
                "password_hash": hash_password(body.password),
                "role": "admin",
                "is_active": True,
                "employee_id": None,
                "token_version": 0,
                "created_at": now,
                "updated_at": now,
                "last_login_at": now,
            }
        )
    except DuplicateKeyError:
        db.settings.delete_one({"_id": SETUP_MARKER_ID})
        raise AppError(409, "USERNAME_TAKEN", "That username is already taken.")
    except Exception:
        db.settings.delete_one({"_id": SETUP_MARKER_ID})
        raise

    user = db.users.find_one({"_id": result.inserted_id})
    audit.record(db, user, "auth.setup", f"Created the first administrator account '{user['username']}'.", "user", user["_id"])
    return _start_session(db, user, request, response)


@router.post("/login", response_model=TokenResponse)
def login(body: LoginRequest, request: Request, response: Response, db: Database = Depends(get_database)) -> dict:
    get_login_limiter().check(_client_ip(request), "Too many sign-in attempts. Wait a minute and try again.")

    user = db.users.find_one({"username": body.username.strip().lower()})
    if user is None:
        verify_password(body.password, _dummy_hash())
        raise AppError(401, "INVALID_CREDENTIALS", "Invalid username or password.")
    if not verify_password(body.password, user["password_hash"]) or not user["is_active"]:
        raise AppError(401, "INVALID_CREDENTIALS", "Invalid username or password.")

    db.users.update_one({"_id": user["_id"]}, {"$set": {"last_login_at": utcnow()}})
    user = db.users.find_one({"_id": user["_id"]})
    return _start_session(db, user, request, response)


@router.post("/refresh", response_model=TokenResponse)
def refresh(request: Request, response: Response, db: Database = Depends(get_database)) -> dict:
    """Exchange the refresh cookie for a new access token (and a rotated refresh cookie)."""
    _require_csrf_header(request)
    get_refresh_limiter().check(_client_ip(request), "Too many requests. Wait a minute and try again.")
    token = request.cookies.get(REFRESH_COOKIE)
    if not token:
        raise AppError(401, "NOT_AUTHENTICATED", "Please sign in to continue.")
    try:
        user, session, new_token = rotate_session(db, token, request.headers.get("user-agent", ""))
    except AppError as err:
        # Answer directly so that the cookie-clearing header reaches the browser.
        failed = JSONResponse(status_code=err.status_code, content={"detail": err.message, "code": err.code})
        if err.code != "REFRESH_RACE":
            _clear_refresh_cookie(failed)
        return failed  # type: ignore[return-value]
    _set_refresh_cookie(response, new_token, session)
    return _token_body(db, user, str(session["_id"]))


@router.post("/logout")
def logout(request: Request, response: Response, db: Database = Depends(get_database)) -> dict:
    """End this sign-in session. Works even when the access token has already expired."""
    _require_csrf_header(request)
    token = request.cookies.get(REFRESH_COOKIE)
    if token:
        revoke_by_token(db, token)
    _clear_refresh_cookie(response)
    return {"ok": True}


@router.get("/me", response_model=UserPublic)
def me(user: dict = Depends(get_current_user), db: Database = Depends(get_database)) -> dict:
    return _user_public(db, user)


@router.post("/change-password", response_model=TokenResponse)
def change_password(
    body: ChangePasswordRequest,
    request: Request,
    response: Response,
    user: dict = Depends(get_current_user),
    db: Database = Depends(get_database),
) -> dict:
    """Change your own password. Signs out every other device; this one stays signed in."""
    get_login_limiter().check(f"pw:{user['_id']}", "Too many attempts. Wait a minute and try again.")
    if not verify_password(body.current_password, user["password_hash"]):
        raise AppError(400, "WRONG_PASSWORD", "The current password is incorrect.", errors=[
            {"field": "current_password", "message": "The current password is incorrect."}
        ])
    if verify_password(body.new_password, user["password_hash"]):
        raise AppError(400, "SAME_PASSWORD", "Choose a password different from the current one.", errors=[
            {"field": "new_password", "message": "Choose a password different from the current one."}
        ])
    db.users.update_one(
        {"_id": user["_id"]},
        {"$set": {"password_hash": hash_password(body.new_password), "updated_at": utcnow()}, "$inc": {"token_version": 1}},
    )
    revoke_user_sessions(db, user["_id"])
    audit.record(db, user, "auth.password_change", "Changed their own password.", "user", user["_id"])
    fresh = db.users.find_one({"_id": user["_id"]})
    return _start_session(db, fresh, request, response)
