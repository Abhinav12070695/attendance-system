"""Test fixtures.

- MongoDB is replaced by mongomock (an in-memory fake) so tests run without a server.
- The face engine is replaced by FakeFaceEngine, which derives an embedding from the
  image's average colour. This exercises every code path around verification
  (match, mismatch, no face, multiple faces) without loading TensorFlow.
  The running application never uses this fake.
"""

import io
import os
import tempfile

# Settings must be in the environment before the app is imported.
os.environ.setdefault("JWT_SECRET", "test-secret-" + "x" * 40)
os.environ.setdefault("AADHAAR_PEPPER", "test-pepper-123456")
os.environ.setdefault("MONGO_DB_NAME", "attendance_test")
os.environ.setdefault("LOGIN_ATTEMPTS_PER_MINUTE", "1000")
os.environ.setdefault("UPLOAD_DIR", tempfile.mkdtemp(prefix="att-uploads-"))
os.environ.setdefault("APP_TIMEZONE", "Asia/Kolkata")
os.environ.setdefault("FACE_WARMUP", "false")

import mongomock  # noqa: E402
import numpy as np  # noqa: E402
import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from PIL import Image  # noqa: E402

import app.db as app_db  # noqa: E402
from app.errors import AppError  # noqa: E402

MOCK_CLIENT = mongomock.MongoClient(tz_aware=True)
app_db._client = MOCK_CLIENT

from app.main import app  # noqa: E402
from app.services.face import get_face_engine  # noqa: E402


def colour_embedding(colour) -> list[float]:
    """Fake 'face embedding': the colour's hue direction (grey component removed), so that
    distinct hues are far apart in cosine distance and the same hue is ~0 apart."""
    c = np.asarray(colour, dtype=np.float64)
    return [*(float(v) for v in c - c.mean()), 1.0]


class FakeFaceEngine:
    model_name = "Facenet512"

    def represent(self, rgb_image: np.ndarray) -> list[float]:
        mean = rgb_image.reshape(-1, 3).mean(axis=0)
        if mean.sum() < 30:  # nearly black image = "no face"
            raise AppError(422, "NO_FACE", "No face was detected.")
        if mean[1] > 200 and mean[0] < 50 and mean[2] < 50:  # pure green = "two faces"
            raise AppError(422, "MULTIPLE_FACES", "More than one face was detected.")
        return colour_embedding(mean)

    # Multi-face: a "group photo" is a black image with one coloured rectangle per face (see
    # make_group_image). Each rectangle is one detected face; its colour is its identity.
    # Special colours simulate detector conditions: LOW_CONFIDENCE_FACE, SPOOF_FACE, and
    # ENGINE_FAILURE (the engine raises, as when DeepFace crashes).
    reverse_order = False  # report faces right-to-left, to prove results don't depend on detector order

    def _faces(self, rgb_image: np.ndarray, with_embedding: bool):
        from app.services.face import DetectedFace

        lit = rgb_image.sum(axis=2) > 30
        if (np.abs(rgb_image.astype(int) - ENGINE_FAILURE).sum(axis=2) < 20).any():
            raise AppError(503, "FACE_ENGINE_ERROR", "Face processing is temporarily unavailable. Please try again.")
        columns = lit.any(axis=0)
        faces, x = [], 0
        width = rgb_image.shape[1]
        while x < width:
            if not columns[x]:
                x += 1
                continue
            start = x
            while x < width and columns[x]:
                x += 1
            rows = np.where(lit[:, start:x].any(axis=1))[0]
            y0, y1 = int(rows.min()), int(rows.max()) + 1
            colour = rgb_image[y0:y1, start:x].reshape(-1, 3).mean(axis=0)
            near = lambda c: np.abs(colour - np.array(c)).sum() < 20  # noqa: E731
            faces.append(
                DetectedFace(
                    x=start,
                    y=y0,
                    w=x - start,
                    h=y1 - y0,
                    confidence=0.5 if near(LOW_CONFIDENCE_FACE) else 0.99,
                    embedding=colour_embedding(colour) if with_embedding else None,
                    is_real=False if near(SPOOF_FACE) else None,
                )
            )
        return list(reversed(faces)) if self.reverse_order else faces

    def analyze_faces(self, rgb_image: np.ndarray):
        return self._faces(rgb_image, with_embedding=True)

    def detect_faces(self, rgb_image: np.ndarray):
        return self._faces(rgb_image, with_embedding=False)


def make_group_image(faces: list, gap: int = 30, face_size: tuple[int, int] = (80, 100), at_left_edge: bool = False) -> bytes:
    """PNG 'group photo' for FakeFaceEngine: one rectangle per face, left to right.

    Each entry is a colour, or (colour, (width, height)) for a face of another size."""
    specs = [f if isinstance(f[0], tuple) else (f, face_size) for f in faces]
    width = (0 if at_left_edge else gap) + sum(size[0] + gap for _, size in specs)
    height = max([size[1] for _, size in specs] + [face_size[1]]) + 2 * gap
    image = Image.new("RGB", (max(width, 64), height), (0, 0, 0))
    x = 0 if at_left_edge else gap
    for colour, (w, h) in specs:
        image.paste(Image.new("RGB", (w, h), colour), (x, gap))
        x += w + gap
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def make_image(color: tuple[int, int, int], fmt: str = "JPEG") -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", (64, 64), color).save(buffer, format=fmt)
    return buffer.getvalue()


PERSON_A = (220, 40, 40)
PERSON_A_AGAIN = (215, 45, 42)
PERSON_B = (30, 40, 220)
NO_FACE = (0, 0, 0)
TWO_FACES = (0, 255, 0)
# Multi-face colours (see FakeFaceEngine._faces).
UNREGISTERED = (40, 200, 60)  # far from every enrolled test colour: never within the threshold
LOW_CONFIDENCE_FACE = (128, 128, 128)
SPOOF_FACE = (255, 0, 255)
ENGINE_FAILURE = (255, 255, 0)

ADMIN = {"username": "admin", "full_name": "Test Admin", "password": "AdminPass#2026"}


@pytest.fixture(autouse=True)
def fresh_db():
    # The app's shutdown hook clears the client after each TestClient; reattach the fake.
    app_db._client = MOCK_CLIENT
    MOCK_CLIENT.drop_database(os.environ["MONGO_DB_NAME"])
    app_db.init_indexes(app_db.get_db())
    yield


@pytest.fixture
def client():
    app.dependency_overrides[get_face_engine] = lambda: FakeFaceEngine()
    with TestClient(app) as test_client:
        yield test_client
    app.dependency_overrides.clear()
    app_db._client = MOCK_CLIENT


def auth_header(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture
def admin_token(client) -> str:
    response = client.post("/api/auth/setup", json=ADMIN)
    assert response.status_code == 201, response.text
    return response.json()["access_token"]


@pytest.fixture
def user_token(client, admin_token) -> str:
    response = client.post(
        "/api/users",
        headers=auth_header(admin_token),
        json={"username": "operator", "full_name": "Field Operator", "password": "OperatorPass#1", "role": "user"},
    )
    assert response.status_code == 201, response.text
    login = client.post("/api/auth/login", json={"username": "operator", "password": "OperatorPass#1"})
    assert login.status_code == 200, login.text
    return login.json()["access_token"]


@pytest.fixture
def employee_with_face(client, admin_token) -> dict:
    created = client.post(
        "/api/employees",
        headers=auth_header(admin_token),
        json={"emp_code": "FW-001", "name": "Test Worker One"},
    )
    assert created.status_code == 201, created.text
    employee = created.json()
    registered = client.post(
        f"/api/employees/{employee['id']}/face",
        headers=auth_header(admin_token),
        files={"image": ("face.jpg", make_image(PERSON_A), "image/jpeg")},
    )
    assert registered.status_code == 200, registered.text
    return registered.json()


WORKER = {"username": "worker1", "full_name": "Test Worker One", "password": "WorkerPass#2026"}
CSRF = {"X-Requested-With": "fetch"}


@pytest.fixture
def employee_account(client, admin_token, employee_with_face) -> dict:
    """A sign-in account linked to employee_with_face. Returns {token, user, employee}."""
    created = client.post(
        "/api/users",
        headers=auth_header(admin_token),
        json={**WORKER, "role": "user", "employee_id": employee_with_face["id"]},
    )
    assert created.status_code == 201, created.text
    login = client.post("/api/auth/login", json={"username": WORKER["username"], "password": WORKER["password"]})
    assert login.status_code == 200, login.text
    return {"token": login.json()["access_token"], "user": login.json()["user"], "employee": employee_with_face}


def seed_session(employee: dict, day: str, start: str, end: str | None = None, status: str | None = None) -> dict:
    """Insert a historical attendance session. Times are HH:MM in APP_TIMEZONE on `day`."""
    from datetime import date, datetime, time, timezone

    from bson import ObjectId

    from app.utils_time import local_timezone

    tz = local_timezone()
    d = date.fromisoformat(day)

    def at(hhmm: str) -> datetime:
        h, m = map(int, hhmm.split(":"))
        return datetime.combine(d, time(h, m), tzinfo=tz).astimezone(timezone.utc)

    oid = ObjectId(employee["id"])
    doc = {
        "employee_id": oid,
        "emp_code": employee["emp_code"],
        "employee_name": employee["name"],
        "punch_date": day,
        "day_key": f"{oid}:{day}",
        "status": status or ("completed" if end else "open"),
        "punch_in_at": at(start),
        "punch_out_at": at(end) if end else None,
        "punch_in_verification": None,
        "punch_out_verification": None,
        "correction": None,
        "created_at": at(start),
        "updated_at": at(end or start),
    }
    doc["_id"] = app_db.get_db().attendance.insert_one(doc).inserted_id
    return doc


def set_policy(client, token: str, **values) -> dict:
    body = {"work_start": None, "work_end": None, "grace_minutes": 10, "working_days": [0, 1, 2, 3, 4, 5, 6],
            "holidays": [], "max_session_hours": 16, **values}
    response = client.put("/api/settings/attendance-policy", headers=auth_header(token), json=body)
    assert response.status_code == 200, response.text
    return response.json()


def backdate_employee(employee_id: str, days: int = 60) -> None:
    """Make an employee look as if registered `days` ago (for absence calculations)."""
    from datetime import timedelta

    from bson import ObjectId

    from app.utils_time import utcnow

    app_db.get_db().employees.update_one(
        {"_id": ObjectId(employee_id)}, {"$set": {"created_at": utcnow() - timedelta(days=days)}}
    )
