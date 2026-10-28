"""Refresh-token sessions: cookie flags, rotation, reuse detection, CSRF, logout, password change."""

from datetime import timedelta

from app.db import get_db
from app.utils_time import utcnow
from tests.conftest import ADMIN, CSRF, auth_header

COOKIE = "fa_refresh"


def _cookie_header(response) -> str:
    return response.headers.get("set-cookie", "")


def test_login_sets_httponly_strict_cookie_scoped_to_auth(client, admin_token):
    response = client.post("/api/auth/login", json={"username": ADMIN["username"], "password": ADMIN["password"]})
    header = _cookie_header(response).lower()
    assert f"{COOKIE}=" in header
    assert "httponly" in header and "samesite=strict" in header and "path=/api/auth" in header
    # The refresh token never appears in the JSON body.
    assert COOKIE not in response.text and "refresh" not in response.json()
    # Only a hash is stored.
    token = response.cookies.get(COOKIE)
    assert get_db().sessions.find_one({"token_hash": token}) is None


def test_refresh_rotates_and_returns_new_access_token(client, admin_token):
    first_cookie = client.cookies.get(COOKIE)
    response = client.post("/api/auth/refresh", headers=CSRF)
    assert response.status_code == 200, response.text
    assert response.json()["user"]["username"] == ADMIN["username"]
    new_access = response.json()["access_token"]
    assert new_access != admin_token
    assert client.cookies.get(COOKIE) != first_cookie  # rotated
    assert client.get("/api/auth/me", headers=auth_header(new_access)).status_code == 200


def test_refresh_requires_csrf_header_and_cookie(client, admin_token):
    assert client.post("/api/auth/refresh").json()["code"] == "CSRF_CHECK_FAILED"
    client.cookies.clear()
    response = client.post("/api/auth/refresh", headers=CSRF)
    assert response.status_code == 401 and response.json()["code"] == "NOT_AUTHENTICATED"


def test_reused_refresh_token_revokes_the_whole_session(client, admin_token):
    stolen = client.cookies.get(COOKIE)
    assert client.post("/api/auth/refresh", headers=CSRF).status_code == 200
    current = client.cookies.get(COOKIE)

    # Within the grace window an old token gets a "retry" answer and nothing is revoked.
    client.cookies.set(COOKIE, stolen, path="/api/auth")
    race = client.post("/api/auth/refresh", headers=CSRF)
    assert race.status_code == 401 and race.json()["code"] == "REFRESH_RACE"

    # Long after rotation, presenting the old token is treated as theft.
    get_db().sessions.update_many({"rotated_at": {"$ne": None}}, {"$set": {"rotated_at": utcnow() - timedelta(minutes=5)}})
    client.cookies.set(COOKIE, stolen, path="/api/auth")
    reuse = client.post("/api/auth/refresh", headers=CSRF)
    assert reuse.status_code == 401 and reuse.json()["code"] == "SESSION_REVOKED"

    # ...and the legitimate holder's newer token no longer works either.
    client.cookies.set(COOKIE, current, path="/api/auth")
    assert client.post("/api/auth/refresh", headers=CSRF).status_code == 401
    # Access tokens of the revoked family stop working at once.
    assert client.get("/api/auth/me", headers=auth_header(admin_token)).status_code == 401


def test_expired_session_cannot_refresh(client, admin_token):
    get_db().sessions.update_many({}, {"$set": {"expires_at": utcnow() - timedelta(seconds=1)}})
    response = client.post("/api/auth/refresh", headers=CSRF)
    assert response.status_code == 401 and response.json()["code"] == "SESSION_EXPIRED"
    assert f"{COOKIE}=" in _cookie_header(response)  # cookie cleared


def test_deactivated_user_cannot_refresh(client, admin_token, user_token):
    operator = get_db().users.find_one({"username": "operator"})
    client.patch(f"/api/users/{operator['_id']}", headers=auth_header(admin_token), json={"is_active": False})
    assert client.get("/api/auth/me", headers=auth_header(user_token)).status_code == 401
    assert get_db().sessions.count_documents({"user_id": operator["_id"], "revoked_at": None}) == 0


def test_logout_ends_refresh_and_access(client, admin_token):
    assert client.post("/api/auth/logout", headers=CSRF).status_code == 200
    assert client.post("/api/auth/refresh", headers=CSRF).status_code == 401
    assert client.get("/api/auth/me", headers=auth_header(admin_token)).status_code == 401


def test_change_password(client, admin_token):
    headers = auth_header(admin_token)
    wrong = client.post("/api/auth/change-password", headers=headers, json={"current_password": "nope-nope", "new_password": "BrandNewPass#1"})
    assert wrong.status_code == 400 and wrong.json()["errors"][0]["field"] == "current_password"
    same = client.post("/api/auth/change-password", headers=headers, json={"current_password": ADMIN["password"], "new_password": ADMIN["password"]})
    assert same.status_code == 400
    weak = client.post("/api/auth/change-password", headers=headers, json={"current_password": ADMIN["password"], "new_password": "short"})
    assert weak.status_code == 422

    ok = client.post("/api/auth/change-password", headers=headers, json={"current_password": ADMIN["password"], "new_password": "BrandNewPass#1"})
    assert ok.status_code == 200
    # The old access token is revoked; the response carries a fresh one for this device.
    assert client.get("/api/auth/me", headers=headers).status_code == 401
    assert client.get("/api/auth/me", headers=auth_header(ok.json()["access_token"])).status_code == 200
    assert client.post("/api/auth/login", json={"username": "admin", "password": ADMIN["password"]}).status_code == 401
    assert client.post("/api/auth/login", json={"username": "admin", "password": "BrandNewPass#1"}).status_code == 200
    assert get_db().audit_logs.count_documents({"action": "auth.password_change"}) == 1
