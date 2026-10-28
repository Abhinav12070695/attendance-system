import hashlib
import hmac
import secrets
import uuid
from datetime import datetime, timedelta, timezone

import bcrypt
import jwt

from app.config import get_settings

BCRYPT_ROUNDS = 12


def hash_password(password: str) -> str:
    hashed = bcrypt.hashpw(password.encode("utf-8"), bcrypt.gensalt(rounds=BCRYPT_ROUNDS))
    return hashed.decode("utf-8")


def verify_password(password: str, password_hash: str) -> bool:
    try:
        return bcrypt.checkpw(password.encode("utf-8"), password_hash.encode("utf-8"))
    except ValueError:
        return False


def create_access_token(user_id: str, role: str, token_version: int, session_id: str) -> tuple[str, int]:
    """Short-lived signed JWT.

    `tv` (token_version) and `sid` (sign-in session) let the server revoke tokens before they
    expire: logout revokes the session, password/role/status changes bump token_version."""
    settings = get_settings()
    now = datetime.now(timezone.utc)
    expires_in = settings.access_token_ttl_minutes * 60
    payload = {
        "sub": user_id,
        "role": role,
        "tv": token_version,
        "sid": session_id,
        "iat": now,
        "exp": now + timedelta(seconds=expires_in),
        "jti": uuid.uuid4().hex,
    }
    token = jwt.encode(payload, settings.jwt_secret, algorithm=settings.jwt_algorithm)
    return token, expires_in


def decode_access_token(token: str) -> dict:
    settings = get_settings()
    return jwt.decode(
        token,
        settings.jwt_secret,
        algorithms=[settings.jwt_algorithm],
        options={"require": ["exp", "sub", "iat", "sid"]},
    )


def new_refresh_token() -> str:
    return secrets.token_urlsafe(32)


def hash_refresh_token(token: str) -> str:
    """Refresh tokens are stored only as SHA-256 hashes: a database leak does not reveal them."""
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def hash_aadhaar(number: str) -> str:
    """Keyed hash of an Aadhaar number. The plaintext number is never stored."""
    key = get_settings().aadhaar_pepper.encode("utf-8")
    return hmac.new(key, number.encode("utf-8"), hashlib.sha256).hexdigest()
