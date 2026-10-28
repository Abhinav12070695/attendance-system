"""Tests for configuration safety, sessions, timezones, database recovery, biometric
erasure, anti-spoofing logic and production frontend serving."""

from datetime import datetime, timezone

import jwt
import numpy as np
import pytest
from fastapi.testclient import TestClient
from pymongo.errors import AutoReconnect, OperationFailure, ServerSelectionTimeoutError

import app.db as app_db
from app.config import Settings, get_settings, validate_settings
from app.db import get_db
from app.errors import AppError
from app.routers.attendance import local_stamp as _local
from app.services import face as face_module
from app.utils_time import local_date_str
from tests.conftest import PERSON_A, auth_header, make_image

GOOD = {"jwt_secret": "s" * 40, "aadhaar_pepper": "p" * 20}


@pytest.fixture
def settings_env(monkeypatch):
    """Change settings for one test, then restore the cached test settings."""

    def apply(**env):
        for key, value in env.items():
            monkeypatch.setenv(key, value)
        get_settings.cache_clear()
        return get_settings()

    yield apply
    get_settings.cache_clear()


# ------------------------------------------------------------------ configuration


def test_placeholder_secrets_are_rejected():
    with pytest.raises(RuntimeError, match="JWT_SECRET"):
        validate_settings(Settings(jwt_secret="replace-with-a-long-random-string-of-at-least-32-characters", aadhaar_pepper="p" * 20))
    with pytest.raises(RuntimeError, match="AADHAAR_PEPPER"):
        validate_settings(Settings(jwt_secret="s" * 40, aadhaar_pepper="replace-with-another-random-string-16-plus"))


def test_invalid_settings_are_reported_together():
    with pytest.raises(RuntimeError) as info:
        validate_settings(Settings(**GOOD, access_token_ttl_minutes=1, app_timezone="Mars/Base", cors_origins="*"))
    message = str(info.value)
    assert "ACCESS_TOKEN_TTL_MINUTES" in message and "APP_TIMEZONE" in message and "CORS_ORIGINS" in message


def test_default_token_lifetimes():
    settings = Settings(**GOOD)
    assert settings.access_token_ttl_minutes == 15  # short-lived access token
    assert settings.refresh_token_days == 7  # sign-in renewed in the background for a week


def test_issued_token_matches_configured_lifetime(client, admin_token):
    claims = jwt.decode(admin_token, get_settings().jwt_secret, algorithms=["HS256"])
    assert claims["exp"] - claims["iat"] == get_settings().access_token_ttl_minutes * 60
    assert "role" in claims and "password" not in str(claims)


def test_token_with_wrong_signature_rejected(client, admin_token):
    claims = jwt.decode(admin_token, get_settings().jwt_secret, algorithms=["HS256"])
    forged = jwt.encode(claims, "a-different-secret-" + "x" * 30, algorithm="HS256")
    response = client.get("/api/auth/me", headers=auth_header(forged))
    assert response.status_code == 401 and response.json()["code"] == "INVALID_TOKEN"


def test_unsigned_token_rejected(client, admin_token):
    claims = jwt.decode(admin_token, get_settings().jwt_secret, algorithms=["HS256"])
    unsigned = jwt.encode(claims, key=None, algorithm="none")
    assert client.get("/api/auth/me", headers=auth_header(unsigned)).status_code == 401


# ------------------------------------------------------------------ timezones and DST


@pytest.mark.parametrize(
    ("utc", "expected"),
    [
        # New York: EDT (-04:00) before 1 Nov 2026 06:00 UTC, EST (-05:00) after.
        (datetime(2026, 11, 1, 5, 30, tzinfo=timezone.utc), "2026-11-01 01:30:00 -0400"),
        (datetime(2026, 11, 1, 6, 30, tzinfo=timezone.utc), "2026-11-01 01:30:00 -0500"),
        # Spring forward on 8 Mar 2027.
        (datetime(2027, 3, 14, 6, 59, tzinfo=timezone.utc), "2027-03-14 01:59:00 -0500"),
        (datetime(2027, 3, 14, 7, 0, tzinfo=timezone.utc), "2027-03-14 03:00:00 -0400"),
    ],
)
def test_csv_times_follow_daylight_saving(settings_env, utc, expected):
    settings_env(APP_TIMEZONE="America/New_York")
    assert _local(utc) == expected


def test_business_date_uses_configured_timezone(settings_env):
    moment = datetime(2026, 10, 17, 20, 0, tzinfo=timezone.utc)  # 01:30 next day in India
    settings_env(APP_TIMEZONE="Asia/Kolkata")
    assert local_date_str(moment) == "2026-10-18"
    settings_env(APP_TIMEZONE="America/New_York")
    assert local_date_str(moment) == "2026-10-17"


def test_meta_reports_timezone(client):
    assert client.get("/api/meta").json()["timezone"] == "Asia/Kolkata"


# ------------------------------------------------------------------ database recovery


def test_indexes_created_once_database_becomes_reachable(client, monkeypatch):
    """MongoDB down at first: requests get 503. When it is back, indexes are built before use."""
    real_init = app_db.init_indexes
    calls = {"n": 0}

    def flaky(db):
        calls["n"] += 1
        if calls["n"] == 1:
            raise ServerSelectionTimeoutError("no servers")
        real_init(db)

    get_db().attendance.drop_indexes()
    monkeypatch.setattr(app_db, "init_indexes", flaky)
    app_db._indexes_ready = False

    down = client.get("/api/auth/setup-status")
    assert down.status_code == 503 and down.json()["code"] == "DB_UNAVAILABLE"
    up = client.get("/api/auth/setup-status")
    assert up.status_code == 200
    assert "uniq_open_session_per_employee" in get_db().attendance.index_information()


def test_requests_refused_when_unique_indexes_cannot_be_built(client, monkeypatch):
    def broken(db):
        raise OperationFailure("E11000 duplicate key", code=11000, details={"codeName": "DuplicateKey"})

    monkeypatch.setattr(app_db, "init_indexes", broken)
    app_db._indexes_ready = False
    response = client.get("/api/auth/setup-status")
    assert response.status_code == 503 and response.json()["code"] == "DB_SETUP_INCOMPLETE"


def test_dropped_connection_mid_request_is_503(client, admin_token, monkeypatch):
    collection_class = type(get_db().employees)  # mongomock here, pymongo in production

    def drop(*args, **kwargs):
        raise AutoReconnect("connection reset")

    monkeypatch.setattr(collection_class, "count_documents", drop)
    response = client.get("/api/employees", headers=auth_header(admin_token))
    assert response.status_code == 503 and response.json()["code"] == "DB_UNAVAILABLE"
    assert "mongodb://" not in response.text


# ------------------------------------------------------------------ biometric erasure


def test_admin_can_erase_biometric_data(client, admin_token, user_token, employee_with_face):
    emp = employee_with_face["id"]
    client.post(
        "/api/attendance/punch",
        headers=auth_header(admin_token),
        data={"employee_id": emp, "action": "punch_in"},
        files={"image": ("p.jpg", make_image(PERSON_A), "image/jpeg")},
    )
    assert client.delete(f"/api/employees/{emp}/face", headers=auth_header(user_token)).status_code == 403

    response = client.delete(f"/api/employees/{emp}/face", headers=auth_header(admin_token))
    assert response.status_code == 200
    assert response.json()["has_face"] is False and response.json()["has_photo"] is False
    assert get_db().face_templates.count_documents({}) == 0
    assert client.get(f"/api/employees/{emp}/photo", headers=auth_header(admin_token)).status_code == 404
    # History stays; new punches need a fresh registration.
    assert get_db().attendance.count_documents({}) == 1
    blocked = client.post(
        "/api/attendance/punch",
        headers=auth_header(admin_token),
        data={"employee_id": emp, "action": "punch_out"},
        files={"image": ("p.jpg", make_image(PERSON_A), "image/jpeg")},
    )
    assert blocked.json()["code"] == "NO_FACE_REGISTERED"


# ------------------------------------------------------------------ anti-spoofing logic


class StubDeepFace:
    """Stands in for the DeepFace module so the real DeepFaceEngine code path runs."""

    def __init__(self, is_real: bool):
        self.is_real = is_real

    def represent(self, **kwargs):
        return [{"embedding": [0.1] * 512, "facial_area": {"x": 0, "y": 0, "w": 100, "h": 100}}]

    def extract_faces(self, **kwargs):
        assert kwargs["anti_spoofing"] is True
        return [{"facial_area": {"x": 0, "y": 0, "w": 100, "h": 100}, "is_real": self.is_real, "antispoof_score": 0.97}]


def _engine(is_real: bool) -> face_module.DeepFaceEngine:
    engine = face_module.DeepFaceEngine()
    engine._deepface = StubDeepFace(is_real)
    return engine


def test_spoof_is_rejected_when_enabled(settings_env, monkeypatch):
    settings_env(FACE_ANTI_SPOOFING="true")
    monkeypatch.setattr(face_module, "torch_installed", lambda: True)
    image = np.zeros((64, 64, 3), dtype=np.uint8)
    assert len(_engine(is_real=True).represent(image)) == 512
    with pytest.raises(AppError) as info:
        _engine(is_real=False).represent(image)
    assert info.value.code == "SPOOF_SUSPECTED"


def test_anti_spoofing_fails_closed_without_torch(settings_env, monkeypatch):
    settings_env(FACE_ANTI_SPOOFING="true")
    monkeypatch.setattr(face_module, "torch_installed", lambda: False)
    with pytest.raises(AppError) as info:
        _engine(is_real=True).represent(np.zeros((64, 64, 3), dtype=np.uint8))
    assert info.value.code == "ANTI_SPOOFING_UNAVAILABLE"


def test_anti_spoofing_off_by_default(settings_env):
    settings_env()
    engine = _engine(is_real=False)  # would be a spoof, but the check is disabled
    assert len(engine.represent(np.zeros((64, 64, 3), dtype=np.uint8))) == 512


# ------------------------------------------------------------------ production frontend serving


def test_backend_serves_built_frontend(settings_env, tmp_path):
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text("<!doctype html><title>app</title>")
    (dist / "assets" / "app.js").write_text("console.log(1)")
    (dist / "favicon.svg").write_text("<svg/>")
    (tmp_path / "secret.txt").write_text("outside dist")
    settings_env(SERVE_FRONTEND_DIR=str(dist))

    from app.main import create_app

    with TestClient(create_app()) as prod:
        assert prod.get("/").text.startswith("<!doctype html>")
        assert "Content-Security-Policy" in prod.get("/").headers
        assert prod.get("/employees/abc123").text.startswith("<!doctype html>")  # client-side route
        assert prod.get("/assets/app.js").text == "console.log(1)"
        assert prod.get("/favicon.svg").text == "<svg/>"
        assert "outside dist" not in prod.get("/../secret.txt").text
        assert "outside dist" not in prod.get("/%2e%2e/secret.txt").text
        missing_api = prod.get("/api/does-not-exist")
        assert missing_api.status_code == 404 and missing_api.json()["code"] in ("NOT_FOUND", "HTTP_ERROR")
        assert prod.get("/api/health").json()["status"] == "ok"
    app_db._client = __import__("tests.conftest", fromlist=["MOCK_CLIENT"]).MOCK_CLIENT


class FailingDeepFace(StubDeepFace):
    def __init__(self, message: str):
        super().__init__(is_real=True)
        self.message = message

    def represent(self, **kwargs):
        raise ValueError(self.message)

    def extract_faces(self, **kwargs):
        raise ValueError(self.message)


def test_model_download_failure_is_not_reported_as_no_face(settings_env, monkeypatch):
    settings_env(FACE_ANTI_SPOOFING="true")
    monkeypatch.setattr(face_module, "torch_installed", lambda: True)
    image = np.zeros((64, 64, 3), dtype=np.uint8)
    engine = face_module.DeepFaceEngine()
    engine._deepface = FailingDeepFace("Exception while downloading facenet512_weights.h5 from https://github.com/...")
    with pytest.raises(AppError) as info:
        engine.represent(image)
    assert info.value.code == "FACE_ENGINE_ERROR"

    engine._deepface = FailingDeepFace("Face could not be detected in numpy array. Please confirm that the picture is a face photo")
    with pytest.raises(AppError) as info:
        engine.represent(image)
    assert info.value.code == "NO_FACE"

    stub = StubDeepFace(is_real=True)
    stub.extract_faces = lambda **kwargs: (_ for _ in ()).throw(ValueError("Exception while downloading 2.7_80x80_MiniFASNetV2.pth"))
    engine._deepface = stub
    with pytest.raises(AppError) as info:
        engine.represent(image)
    assert info.value.code == "ANTI_SPOOFING_ERROR"
