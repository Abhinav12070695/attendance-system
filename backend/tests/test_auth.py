from app.ratelimit import SlidingWindowLimiter
from tests.conftest import ADMIN, CSRF, auth_header


def test_health(client):
    response = client.get("/api/health")
    assert response.status_code == 200
    assert response.json()["database"] == "ok"


def test_setup_flow_runs_once(client):
    assert client.get("/api/auth/setup-status").json() == {"setup_required": True}

    first = client.post("/api/auth/setup", json=ADMIN)
    assert first.status_code == 201
    body = first.json()
    assert body["user"]["role"] == "admin"
    assert "password_hash" not in body["user"]

    assert client.get("/api/auth/setup-status").json() == {"setup_required": False}
    second = client.post("/api/auth/setup", json={**ADMIN, "username": "intruder"})
    assert second.status_code == 409
    assert second.json()["code"] == "SETUP_COMPLETE"


def test_setup_validates_password(client):
    response = client.post("/api/auth/setup", json={**ADMIN, "password": "short"})
    assert response.status_code == 422
    assert response.json()["code"] == "VALIDATION_ERROR"


def test_password_is_hashed(client, admin_token):
    from app.db import get_db

    stored = get_db().users.find_one({"username": "admin"})
    assert stored["password_hash"] != ADMIN["password"]
    assert stored["password_hash"].startswith("$2b$")


def test_login_success_and_failure(client, admin_token):
    ok = client.post("/api/auth/login", json={"username": "ADMIN", "password": ADMIN["password"]})
    assert ok.status_code == 200
    assert ok.json()["token_type"] == "bearer"

    wrong = client.post("/api/auth/login", json={"username": "admin", "password": "wrong-password"})
    assert wrong.status_code == 401
    assert wrong.json()["code"] == "INVALID_CREDENTIALS"

    unknown = client.post("/api/auth/login", json={"username": "nobody", "password": "whatever-pass"})
    assert unknown.status_code == 401
    assert unknown.json()["detail"] == wrong.json()["detail"]  # no username enumeration


def test_protected_routes_require_token(client):
    for path in ("/api/auth/me", "/api/employees", "/api/attendance", "/api/dashboard/summary", "/api/users"):
        response = client.get(path)
        assert response.status_code == 401, path
        assert response.json()["code"] == "NOT_AUTHENTICATED"


def test_garbage_token_rejected(client):
    response = client.get("/api/auth/me", headers=auth_header("not-a-real-token"))
    assert response.status_code == 401
    assert response.json()["code"] == "INVALID_TOKEN"


def test_expired_token_rejected(client, admin_token):
    from datetime import datetime, timedelta, timezone

    import jwt

    from app.config import get_settings
    from app.db import get_db

    user = get_db().users.find_one({"username": "admin"})
    past = datetime.now(timezone.utc) - timedelta(hours=2)
    token = jwt.encode(
        {"sub": str(user["_id"]), "role": "admin", "tv": user["token_version"], "sid": "x" * 24,
         "iat": past, "exp": past + timedelta(minutes=1)},
        get_settings().jwt_secret,
        algorithm="HS256",
    )
    response = client.get("/api/auth/me", headers=auth_header(token))
    assert response.status_code == 401
    assert response.json()["code"] == "SESSION_EXPIRED"


def test_logout_revokes_token(client, admin_token):
    assert client.get("/api/auth/me", headers=auth_header(admin_token)).status_code == 200
    # Logout uses the refresh cookie (set at setup) and needs the CSRF header.
    assert client.post("/api/auth/logout").status_code == 403
    assert client.post("/api/auth/logout", headers=CSRF).status_code == 200
    after = client.get("/api/auth/me", headers=auth_header(admin_token))
    assert after.status_code == 401
    assert after.json()["code"] == "SESSION_REVOKED"


def test_rate_limiter_blocks_after_limit():
    limiter = SlidingWindowLimiter(limit=3, window_seconds=60)
    assert [limiter.allow("1.2.3.4") for _ in range(4)] == [True, True, True, False]
    assert limiter.allow("5.6.7.8") is True
