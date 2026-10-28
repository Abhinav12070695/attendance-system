"""Regression tests for defects found during the project audit."""

import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta

from app.db import get_db
from app.main import app
from app.services.face import get_face_engine
from app.utils_time import utcnow
from tests.conftest import ADMIN, PERSON_A, FakeFaceEngine, auth_header, make_image


class RacingFaceEngine(FakeFaceEngine):
    """Holds every request at the face step until all have passed the pre-checks,
    so they reach the database write at the same time."""

    def __init__(self, parties: int):
        self.barrier = threading.Barrier(parties, timeout=10)

    def represent(self, rgb_image):
        embedding = super().represent(rgb_image)
        self.barrier.wait()
        return embedding


def test_simultaneous_punch_ins_create_one_session(client, admin_token, employee_with_face):
    parties = 5
    engine = RacingFaceEngine(parties)
    app.dependency_overrides[get_face_engine] = lambda: engine

    def punch_in(_):
        return client.post(
            "/api/attendance/punch",
            headers=auth_header(admin_token),
            data={"employee_id": employee_with_face["id"], "action": "punch_in"},
            files={"image": ("p.jpg", make_image(PERSON_A), "image/jpeg")},
        )

    with ThreadPoolExecutor(max_workers=parties) as pool:
        responses = list(pool.map(punch_in, range(parties)))

    codes = sorted(r.status_code for r in responses)
    assert codes == [200] + [409] * (parties - 1), codes
    assert all(r.json()["code"] == "ALREADY_PUNCHED_IN" for r in responses if r.status_code == 409)
    assert get_db().attendance.count_documents({"status": "open"}) == 1


def test_simultaneous_punch_outs_close_once(client, admin_token, employee_with_face):
    emp = employee_with_face["id"]
    client.post(
        "/api/attendance/punch",
        headers=auth_header(admin_token),
        data={"employee_id": emp, "action": "punch_in"},
        files={"image": ("p.jpg", make_image(PERSON_A), "image/jpeg")},
    )
    parties = 4
    engine = RacingFaceEngine(parties)
    app.dependency_overrides[get_face_engine] = lambda: engine

    def punch_out(_):
        return client.post(
            "/api/attendance/punch",
            headers=auth_header(admin_token),
            data={"employee_id": emp, "action": "punch_out"},
            files={"image": ("p.jpg", make_image(PERSON_A), "image/jpeg")},
        )

    with ThreadPoolExecutor(max_workers=parties) as pool:
        responses = list(pool.map(punch_out, range(parties)))

    assert sorted(r.status_code for r in responses) == [200] + [409] * (parties - 1)
    record = get_db().attendance.find_one({})
    assert record["status"] == "completed"
    assert get_db().attendance.count_documents({}) == 1


def test_stale_setup_claim_can_be_recovered(client):
    # Simulates a crash after claiming setup but before creating the admin.
    get_db().settings.insert_one({"_id": "initial_admin_setup", "claimed_at": utcnow()})
    blocked = client.post("/api/auth/setup", json=ADMIN)
    assert blocked.status_code == 409 and blocked.json()["code"] == "SETUP_IN_PROGRESS"

    get_db().settings.update_one(
        {"_id": "initial_admin_setup"}, {"$set": {"claimed_at": utcnow() - timedelta(minutes=5)}}
    )
    recovered = client.post("/api/auth/setup", json=ADMIN)
    assert recovered.status_code == 201


def test_missing_face_stack_gives_clear_message(client, admin_token):
    """The test environment does not install DeepFace, so the real engine reports it plainly."""
    app.dependency_overrides.pop(get_face_engine, None)
    get_face_engine.cache_clear()
    headers = auth_header(admin_token)
    employee = client.post("/api/employees", headers=headers, json={"emp_code": "FW-500", "name": "Engine Test"}).json()
    response = client.post(
        f"/api/employees/{employee['id']}/face",
        headers=headers,
        files={"image": ("f.jpg", make_image(PERSON_A), "image/jpeg")},
    )
    assert response.status_code == 503
    assert response.json()["code"] == "FACE_ENGINE_NOT_INSTALLED"
    assert "requirements-face.txt" in response.json()["detail"]
    assert get_db().face_templates.count_documents({}) == 0
    assert client.get("/api/health").json()["face_engine"] == "not_installed"
    get_face_engine.cache_clear()


def test_csv_uses_local_timezone(client, admin_token, employee_with_face):
    client.post(
        "/api/attendance/punch",
        headers=auth_header(admin_token),
        data={"employee_id": employee_with_face["id"], "action": "punch_in"},
        files={"image": ("p.jpg", make_image(PERSON_A), "image/jpeg")},
    )
    lines = client.get("/api/attendance/export.csv", headers=auth_header(admin_token)).text.strip().splitlines()
    assert "Punch In (Asia/Kolkata)" in lines[0]
    assert "+0530" in lines[1]


def test_secrets_never_in_responses(client, admin_token, employee_with_face):
    headers = auth_header(admin_token)
    bodies = [
        client.get("/api/users", headers=headers).text,
        client.get("/api/auth/me", headers=headers).text,
        client.get("/api/employees", headers=headers).text,
        client.get(f"/api/employees/{employee_with_face['id']}", headers=headers).text,
    ]
    for body in bodies:
        for secret_field in ("password_hash", "token_version", "aadhaar_hash", "embedding"):
            assert secret_field not in body
