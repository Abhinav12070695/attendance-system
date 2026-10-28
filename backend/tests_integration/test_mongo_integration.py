import io
import subprocess
import sys
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from pathlib import Path

import pytest
from bson import ObjectId
from fastapi.testclient import TestClient
from PIL import Image
from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError, ServerSelectionTimeoutError

from tests_integration.conftest import DB_NAME, TEST_URI

BACKEND = Path(__file__).resolve().parent.parent
pytestmark = pytest.mark.skipif(not TEST_URI, reason="Set MONGO_TEST_URI to run MongoDB integration tests")


def _image(color):
    buffer = io.BytesIO()
    Image.new("RGB", (64, 64), color).save(buffer, format="JPEG")
    return buffer.getvalue()


class ColourEngine:
    """Deterministic face stand-in (TensorFlow is not needed to test the database)."""

    model_name = "Facenet512"

    def __init__(self, barrier: threading.Barrier | None = None):
        self.barrier = barrier

    def represent(self, rgb):
        mean = rgb.reshape(-1, 3).mean(axis=0)
        if self.barrier:
            self.barrier.wait()
        return [float(mean[0]), float(mean[1]), float(mean[2]), 1.0]


@pytest.fixture
def api(db):
    import app.db as app_db
    from app.main import app
    from app.services.face import get_face_engine

    app.dependency_overrides[get_face_engine] = lambda: ColourEngine()
    with TestClient(app) as client:
        yield client
    app.dependency_overrides.clear()
    app_db._client = db.client  # the app's shutdown hook clears it


def _admin(api):
    response = api.post("/api/auth/setup", json={"username": "itadmin", "full_name": "Integration Admin", "password": "IntegrationPass1"})
    assert response.status_code == 201, response.text
    return {"Authorization": f"Bearer {response.json()['access_token']}"}


def _employee_with_face(api, headers, code="IT-001"):
    emp = api.post("/api/employees", headers=headers, json={"emp_code": code, "name": "Integration Worker"}).json()
    face = api.post(f"/api/employees/{emp['id']}/face", headers=headers, files={"image": ("f.jpg", _image((200, 40, 40)), "image/jpeg")})
    assert face.status_code == 200, face.text
    return emp


# ------------------------------------------------------------------ initialisation


def test_init_indexes_is_idempotent(db):
    from app.db import init_indexes

    init_indexes(db)
    init_indexes(db)  # second run must not fail or duplicate
    names = set(db.attendance.index_information())
    assert {"idx_att_employee_time", "idx_att_date", "uniq_open_session_per_employee"} <= names
    assert db.attendance.index_information()["uniq_open_session_per_employee"]["unique"] is True
    assert "uniq_emp_code" in db.employees.index_information()
    assert "uniq_username" in db.users.index_information()
    assert "uniq_face_employee" in db.face_templates.index_information()


def test_init_db_script_runs_against_server(db):
    if TEST_URI.startswith("mongomock"):
        pytest.skip("The script opens its own connection; needs a real server")
    import os

    env = {**os.environ, "MONGO_URI": TEST_URI, "MONGO_DB_NAME": DB_NAME}
    result = subprocess.run(
        [sys.executable, str(BACKEND.parent / "scripts" / "init_db.py")], capture_output=True, text=True, env=env, timeout=60
    )
    assert result.returncode == 0, result.stdout + result.stderr
    assert "is ready" in result.stdout


# ------------------------------------------------------------------ constraints


def test_unique_constraints_enforced_by_server(db):
    from app.db import init_indexes

    init_indexes(db)
    db.employees.insert_one({"emp_code": "IT-9"})
    with pytest.raises(DuplicateKeyError):
        db.employees.insert_one({"emp_code": "IT-9"})

    db.users.insert_one({"username": "a", "email": None})
    db.users.insert_one({"username": "b", "email": None})  # many users without email are fine
    db.users.insert_one({"username": "c", "email": "x@example.com"})
    with pytest.raises(DuplicateKeyError):
        db.users.insert_one({"username": "d", "email": "x@example.com"})


def test_partial_index_allows_history_but_one_open_session(db):
    from app.db import init_indexes

    init_indexes(db)
    emp = ObjectId()
    db.attendance.insert_many([{"employee_id": emp, "status": "completed"} for _ in range(3)])
    db.attendance.insert_one({"employee_id": emp, "status": "open"})
    with pytest.raises(DuplicateKeyError):
        db.attendance.insert_one({"employee_id": emp, "status": "open"})
    db.attendance.insert_one({"employee_id": ObjectId(), "status": "open"})  # other employees unaffected


def test_one_session_per_day_index_ignores_old_records(db):
    from app.db import init_indexes

    init_indexes(db)
    emp = ObjectId()
    # Records from before the rule (no day_key) may share a date.
    db.attendance.insert_many([{"employee_id": emp, "punch_date": "2026-01-01", "status": "completed"} for _ in range(2)])
    db.attendance.insert_one({"employee_id": emp, "day_key": f"{emp}:2026-01-02", "status": "completed"})
    with pytest.raises(DuplicateKeyError):
        db.attendance.insert_one({"employee_id": emp, "day_key": f"{emp}:2026-01-02", "status": "completed"})


def test_session_and_link_indexes(db):
    from app.db import init_indexes

    init_indexes(db)
    emp = ObjectId()
    db.users.insert_one({"username": "u1", "employee_id": emp})
    db.users.insert_one({"username": "u2", "employee_id": None})
    db.users.insert_one({"username": "u3", "employee_id": None})  # many unlinked accounts are fine
    with pytest.raises(DuplicateKeyError):
        db.users.insert_one({"username": "u4", "employee_id": emp})
    db.sessions.insert_one({"token_hash": "h1"})
    with pytest.raises(DuplicateKeyError):
        db.sessions.insert_one({"token_hash": "h1"})


def test_conditional_close_is_atomic(db):
    session = db.attendance.insert_one({"employee_id": ObjectId(), "status": "open"}).inserted_id

    def close(_):
        return db.attendance.find_one_and_update(
            {"_id": session, "status": "open"}, {"$set": {"status": "completed"}}, return_document=ReturnDocument.AFTER
        )

    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(close, range(8)))
    assert sum(r is not None for r in results) == 1


def test_timestamps_round_trip_as_utc(db):
    from app.utils_time import utcnow

    now = utcnow()
    db.t.insert_one({"at": now})
    stored = db.t.find_one({})["at"]
    assert stored.tzinfo is not None
    assert abs(stored - now) < timedelta(milliseconds=1)  # BSON keeps millisecond precision


# ------------------------------------------------------------------ through the API


def test_concurrent_punch_ins_through_api(api, db):
    from app.main import app
    from app.services.face import get_face_engine

    headers = _admin(api)
    emp = _employee_with_face(api, headers)
    parties = 8
    engine = ColourEngine(threading.Barrier(parties, timeout=20))
    app.dependency_overrides[get_face_engine] = lambda: engine

    def punch(_):
        return api.post(
            "/api/attendance/punch",
            headers=headers,
            data={"employee_id": emp["id"], "action": "punch_in"},
            files={"image": ("p.jpg", _image((200, 40, 40)), "image/jpeg")},
        )

    with ThreadPoolExecutor(max_workers=parties) as pool:
        codes = sorted(r.status_code for r in pool.map(punch, range(parties)))
    assert codes == [200] + [409] * (parties - 1)
    assert db.attendance.count_documents({"status": "open"}) == 1


def test_full_workflow_persists(api, db):
    headers = _admin(api)
    emp = _employee_with_face(api, headers, code="IT-002")
    for action in ("punch_in", "punch_out"):
        response = api.post(
            "/api/attendance/punch",
            headers=headers,
            data={"employee_id": emp["id"], "action": action},
            files={"image": ("p.jpg", _image((198, 42, 41)), "image/jpeg")},
        )
        assert response.status_code == 200, response.text
    stored = db.attendance.find_one({"employee_id": ObjectId(emp["id"])})
    assert stored["status"] == "completed" and stored["punch_out_at"] >= stored["punch_in_at"]
    summary = api.get("/api/dashboard/summary", headers=headers).json()
    assert summary["completed"] == 1 and summary["checked_in_now"] == 0 and summary["present"] == 1
    # A second session on the same day is refused by the server-side unique index too.
    again = api.post(
        "/api/attendance/punch",
        headers=headers,
        data={"employee_id": emp["id"], "action": "punch_in"},
        files={"image": ("p.jpg", _image((198, 42, 41)), "image/jpeg")},
    )
    assert again.status_code == 409 and again.json()["code"] == "ALREADY_COMPLETED_TODAY"
    # Aadhaar and embeddings are stored only in protected form / separate collection.
    assert "embedding" not in str(db.employees.find_one({"_id": ObjectId(emp["id"])}))


# ------------------------------------------------------------------ camera capture (one or many faces)


def _group_png(colours):
    image = Image.new("RGB", (40 + 120 * len(colours), 160), (0, 0, 0))
    for i, colour in enumerate(colours):
        image.paste(Image.new("RGB", (80, 100), colour), (40 + 120 * i, 30))
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


class GroupColourEngine(ColourEngine):
    """Each coloured rectangle in a black image is a face; hue is identity (see tests/conftest.py)."""

    @staticmethod
    def _embed(colour):
        c = [float(v) for v in colour]
        m = sum(c) / 3
        return [c[0] - m, c[1] - m, c[2] - m, 1.0]

    def represent(self, rgb):
        return self._embed(rgb.reshape(-1, 3).mean(axis=0))

    def analyze_faces(self, rgb):
        from app.services.face import DetectedFace

        lit = rgb.sum(axis=2) > 30
        columns = lit.any(axis=0)
        faces, x = [], 0
        while x < rgb.shape[1]:
            if not columns[x]:
                x += 1
                continue
            start = x
            while x < rgb.shape[1] and columns[x]:
                x += 1
            rows = lit[:, start:x].any(axis=1).nonzero()[0]
            colour = rgb[rows.min():rows.max() + 1, start:x].reshape(-1, 3).mean(axis=0)
            faces.append(DetectedFace(start, int(rows.min()), x - start, int(rows.max() + 1 - rows.min()), 0.99, self._embed(colour)))
        if self.barrier:
            self.barrier.wait()
        return faces

    def detect_faces(self, rgb):
        return self.analyze_faces(rgb)


def _register(api, headers, code, colour):
    emp = api.post("/api/employees", headers=headers, json={"emp_code": code, "name": f"Worker {code}"}).json()
    face = api.post(f"/api/employees/{emp['id']}/face", headers=headers, files={"image": ("f.jpg", _image(colour), "image/jpeg")})
    assert face.status_code == 200, face.text
    return emp


def test_idempotency_ttl_index(db):
    from app.db import init_indexes

    init_indexes(db)
    info = db.idempotency_keys.index_information()
    assert info["ttl_idempotency"]["expireAfterSeconds"] == 0


def test_concurrent_group_captures_through_api(api, db):
    """The same group photo submitted 6 times at once: each employee is punched exactly once."""
    from app.main import app
    from app.services.face import get_face_engine

    app.dependency_overrides[get_face_engine] = lambda: GroupColourEngine()
    headers = _admin(api)
    a = _register(api, headers, "IT-A", (220, 40, 40))
    b = _register(api, headers, "IT-B", (30, 40, 220))
    parties = 6
    engine = GroupColourEngine(threading.Barrier(parties, timeout=20))
    app.dependency_overrides[get_face_engine] = lambda: engine
    image = _group_png([(220, 40, 40), (40, 200, 60), (30, 40, 220)])  # A, unregistered, B

    def capture(_):
        return api.post("/api/attendance/capture", headers=headers, data={"action": "punch_in", "mode": "multi"},
                        files={"image": ("g.png", image, "image/png")})

    with ThreadPoolExecutor(max_workers=parties) as pool:
        bodies = [r.json() for r in pool.map(capture, range(parties))]
    for employee in (a, b):
        statuses = [r["status"] for body in bodies for r in body["results"] if r["employee_id"] == employee["id"]]
        assert statuses.count("verified_and_recorded") == 1, statuses
        assert set(statuses) <= {"verified_and_recorded", "already_checked_in"}
        assert db.attendance.count_documents({"employee_id": ObjectId(employee["id"])}) == 1
    assert all(body["results"][1]["status"] == "unrecognized" for body in bodies)
    assert db.attendance.count_documents({}) == 2


def test_group_capture_idempotent_replay_persists(api, db):
    from app.main import app
    from app.services.face import get_face_engine

    app.dependency_overrides[get_face_engine] = lambda: GroupColourEngine()
    headers = _admin(api)
    a = _register(api, headers, "IT-C", (220, 40, 40))
    image = _group_png([(40, 200, 60), (220, 40, 40)])
    request = {"headers": {**headers, "Idempotency-Key": "it-replay-key-0001"},
               "data": {"action": "punch_in"}, "files": {"image": ("g.png", image, "image/png")}}
    first = api.post("/api/attendance/capture", **request)
    request["files"] = {"image": ("g.png", image, "image/png")}
    again = api.post("/api/attendance/capture", **request)
    assert first.status_code == again.status_code == 200
    assert first.json()["status"] == "partial" and again.json() == first.json()
    assert again.headers.get("Idempotent-Replayed") == "true"
    assert db.attendance.count_documents({"employee_id": ObjectId(a["id"])}) == 1
    assert db.idempotency_keys.count_documents({"state": "completed"}) == 1


def test_unreachable_server_is_reported():
    if TEST_URI.startswith("mongomock"):
        pytest.skip("Needs the real driver")
    from pymongo import MongoClient

    client = MongoClient("mongodb://127.0.0.1:1", serverSelectionTimeoutMS=500)
    with pytest.raises(ServerSelectionTimeoutError):
        client.admin.command("ping")
