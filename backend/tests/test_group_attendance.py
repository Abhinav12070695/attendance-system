"""Camera capture attendance: one person or a group in one photo (POST /api/attendance/capture).

Numbers in test docstrings refer to the scenarios in the multi-face requirements
(1-38 backend; 39-48 are frontend tests). FakeFaceEngine (conftest.py) stands in for DeepFace:
a group photo is a black image with one coloured rectangle per face, and the colour is the
identity. Real-DeepFace checks live in tests_integration/test_real_face_pipeline.py.

Every test runs on a fresh in-memory database (mongomock). Concurrency here exercises the
application logic with threads; MongoDB's own guarantees are tested against a real server in
tests_integration/ (MONGO_TEST_URI).
"""

import threading
import uuid
from concurrent.futures import ThreadPoolExecutor

import pytest
from bson import ObjectId
from pymongo.errors import OperationFailure

import app.db as app_db
from app.config import get_settings
from app.main import app
from app.services import attendance as attendance_service
from app.services import group_attendance
from app.services.face import get_face_engine
from tests.conftest import (
    CSRF,
    ENGINE_FAILURE,
    LOW_CONFIDENCE_FACE,
    PERSON_A,
    PERSON_A_AGAIN,
    PERSON_B,
    SPOOF_FACE,
    UNREGISTERED,
    FakeFaceEngine,
    auth_header,
    make_group_image,
    make_image,
)

PERSON_C = (40, 190, 200)
PERSON_D = (200, 190, 40)
# Two look-alike employees and a face exactly between them (fake distance 0.134 to both).
LOOKALIKE_X = (200, 120, 40)
LOOKALIKE_Y = (200, 40, 120)
BETWEEN_X_AND_Y = (200, 80, 80)
WEAK_MATCH_FOR_X = (150, 200, 40)  # nearest is LOOKALIKE_X at 0.33, just over the 0.30 threshold


def db():
    return app_db.get_db()


def register(client, token, code, colour, name=None) -> dict:
    created = client.post(
        "/api/employees", headers=auth_header(token), json={"emp_code": code, "name": name or f"Worker {code}"}
    )
    assert created.status_code == 201, created.text
    employee = created.json()
    face = client.post(
        f"/api/employees/{employee['id']}/face",
        headers=auth_header(token),
        files={"image": ("face.jpg", make_image(colour), "image/jpeg")},
    )
    assert face.status_code == 200, face.text
    return employee


def capture(client, token, image: bytes, action="punch_in", mode="multi", key=None, extra=None):
    headers = auth_header(token)
    if key:
        headers["Idempotency-Key"] = key
    return client.post(
        "/api/attendance/capture",
        headers=headers,
        data={"action": action, "mode": mode, **(extra or {})},
        files={"image": ("group.png", image, "image/png")},
    )


def by_index(body) -> dict[int, dict]:
    return {r["face_index"]: r for r in body["results"]}


def records(employee_id=None) -> list[dict]:
    query = {"employee_id": ObjectId(employee_id)} if employee_id else {}
    return list(db().attendance.find(query))


def use_engine(engine):
    app.dependency_overrides[get_face_engine] = lambda: engine


# ---------------------------------------------------------------- face detection (1-10)


def test_no_face_in_frame(client, admin_token):
    """1. No face: request rejected before anything is written; preview reports zero faces."""
    register(client, admin_token, "FW-001", PERSON_A)
    blank = make_group_image([])
    response = capture(client, admin_token, blank)
    assert response.status_code == 422 and response.json()["code"] == "NO_FACE"
    preview = client.post("/api/attendance/capture/detect", headers=auth_header(admin_token),
                          files={"image": ("p.png", blank, "image/png")})
    assert preview.status_code == 200 and preview.json()["faces_detected"] == 0
    assert records() == []


@pytest.mark.parametrize("count", [1, 2, 3, 5])
def test_detect_preview_boxes_left_to_right(client, admin_token, count):
    """2-4. One, two, three or more faces: one box each, numbered left to right. Nothing stored."""
    colours = [PERSON_A, PERSON_B, PERSON_C, PERSON_D, UNREGISTERED][:count]
    response = client.post("/api/attendance/capture/detect", headers=auth_header(admin_token),
                           files={"image": ("p.png", make_group_image(colours), "image/png")})
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["faces_detected"] == count == body["usable_faces"]
    xs = [f["bounding_box"]["x"] for f in body["faces"]]
    assert [f["face_index"] for f in body["faces"]] == list(range(1, count + 1))
    assert xs == sorted(xs) and xs[0] == 30  # first rectangle is drawn at x=30
    assert body["faces"][0]["bounding_box"] == {"x": 30, "y": 30, "width": 80, "height": 100}
    assert "embedding" not in response.text and "employee" not in response.text  # detection only
    assert records() == [] and db().idempotency_keys.count_documents({}) == 0


def test_face_at_image_edge_is_not_processed(client, admin_token):
    """5. A face cut off at the border is poor quality; the other face is still processed."""
    a = register(client, admin_token, "FW-001", PERSON_A)
    b = register(client, admin_token, "FW-002", PERSON_B)
    body = capture(client, admin_token, make_group_image([PERSON_A, PERSON_B], at_left_edge=True)).json()
    results = by_index(body)
    assert results[1]["status"] == "poor_face_quality" and "edge" in results[1]["message"]
    assert results[1]["employee_id"] is None
    assert results[2]["status"] == "verified_and_recorded" and results[2]["employee_id"] == b["id"]
    assert records(a["id"]) == [] and len(records(b["id"])) == 1
    assert body["status"] == "partial"


@pytest.mark.parametrize(
    "payload, status, code",
    [
        (b"not an image at all", 415, "UNSUPPORTED_IMAGE"),
        (b"\x89PNG\r\n\x1a\n" + b"corrupt" * 20, 422, "INVALID_IMAGE"),
        (b"", 422, "EMPTY_FILE"),
    ],
)
def test_invalid_or_unreadable_image(client, admin_token, payload, status, code):
    """6. Unreadable uploads are rejected with a clear error and no attendance."""
    register(client, admin_token, "FW-001", PERSON_A)
    response = capture(client, admin_token, payload, key=uuid.uuid4().hex)
    assert response.status_code == status and response.json()["code"] == code
    assert records() == [] and db().idempotency_keys.count_documents({}) == 0


def test_oversized_upload(client, admin_token):
    """7. Uploads over MAX_UPLOAD_MB are refused before decoding."""
    big = b"\x89PNG\r\n\x1a\n" + b"0" * (get_settings().max_upload_bytes + 10)
    response = capture(client, admin_token, big)
    assert response.status_code == 413 and response.json()["code"] == "FILE_TOO_LARGE"
    assert records() == []


def test_too_many_faces(client, admin_token, monkeypatch):
    """8. More faces than FACE_MAX_PER_FRAME: the whole photo is refused, nobody is punched."""
    monkeypatch.setattr(get_settings(), "face_max_per_frame", 2)
    for code, colour in (("FW-001", PERSON_A), ("FW-002", PERSON_B), ("FW-003", PERSON_C)):
        register(client, admin_token, code, colour)
    response = capture(client, admin_token, make_group_image([PERSON_A, PERSON_B, PERSON_C]))
    assert response.status_code == 422 and response.json()["code"] == "TOO_MANY_FACES"
    assert "at most 2" in response.json()["detail"]
    assert records() == []


def test_low_quality_faces_are_not_identified(client, admin_token):
    """9. Low detector confidence and too-small faces are reported, never matched or recorded."""
    register(client, admin_token, "FW-001", PERSON_A)
    image = make_group_image([LOW_CONFIDENCE_FACE, (PERSON_A, (20, 20))])
    body = capture(client, admin_token, image).json()
    statuses = {r["face_index"]: r["status"] for r in body["results"]}
    assert statuses == {1: "poor_face_quality", 2: "poor_face_quality"}
    assert all(r["employee_id"] is None for r in body["results"])
    assert body["status"] == "none_recorded" and body["summary"]["poor_quality"] == 2
    assert body["faces_detected"] == 2 and body["faces_processed"] == 0
    assert records() == []


def test_detector_exception_records_nothing_and_releases_key(client, admin_token):
    """10. Engine failure: 503, nothing recorded, and the same request can be retried."""
    register(client, admin_token, "FW-001", PERSON_A)
    image = make_group_image([PERSON_A, ENGINE_FAILURE])
    key = uuid.uuid4().hex
    first = capture(client, admin_token, image, key=key)
    assert first.status_code == 503 and first.json()["code"] == "FACE_ENGINE_ERROR"
    retry = capture(client, admin_token, image, key=key)
    assert retry.status_code == 503  # processed again, not "in progress" or a replay
    assert records() == []


# ---------------------------------------------------------------- identity matching (11-18)


def test_one_face_matches_one_employee(client, admin_token):
    """11. A confident match is recorded with the server-side identity."""
    a = register(client, admin_token, "FW-001", PERSON_A, name="Asha Rao")
    body = capture(client, admin_token, make_group_image([PERSON_A_AGAIN])).json()
    result = body["results"][0]
    assert result["status"] == "verified_and_recorded"
    assert (result["employee_id"], result["emp_code"], result["employee_name"]) == (a["id"], "FW-001", "Asha Rao")
    assert result["attendance_status"] == "open" and result["recorded_at"] and result["attendance_id"]
    assert body["status"] == "completed" and body["summary"]["recorded"] == 1
    stored = records(a["id"])[0]
    assert stored["punch_in_verification"]["method"] == "identification (multi)"


def test_one_face_matches_no_employee(client, admin_token):
    """12. No employee within the threshold: unrecognized, nothing recorded."""
    register(client, admin_token, "FW-001", PERSON_A)
    body = capture(client, admin_token, make_group_image([UNREGISTERED])).json()
    assert body["results"][0]["status"] == "unrecognized" and body["results"][0]["employee_id"] is None
    assert body["status"] == "none_recorded" and records() == []


def test_similar_employees_are_ambiguous(client, admin_token):
    """13. A face about equally close to two employees is never assigned to either."""
    x = register(client, admin_token, "FW-001", LOOKALIKE_X)
    y = register(client, admin_token, "FW-002", LOOKALIKE_Y)
    body = capture(client, admin_token, make_group_image([BETWEEN_X_AND_Y])).json()
    assert body["results"][0]["status"] == "ambiguous" and body["results"][0]["employee_id"] is None
    assert records() == []
    # Each look-alike photographed alone is still recognised (they are not too similar to enrol).
    alone = capture(client, admin_token, make_group_image([LOOKALIKE_X, LOOKALIKE_Y])).json()
    assert [r["employee_id"] for r in alone["results"]] == [x["id"], y["id"]]


def test_face_outside_threshold_is_unrecognized(client, admin_token, monkeypatch):
    """14. The nearest employee is not accepted when the distance exceeds FACE_THRESHOLD."""
    register(client, admin_token, "FW-001", PERSON_A)
    near = LOOKALIKE_X  # fake distance 0.134 from PERSON_A
    monkeypatch.setattr(get_settings(), "face_threshold", 0.10)
    body = capture(client, admin_token, make_group_image([near])).json()
    assert body["results"][0]["status"] == "unrecognized" and records() == []
    monkeypatch.setattr(get_settings(), "face_threshold", 0.30)
    body = capture(client, admin_token, make_group_image([near])).json()
    assert body["results"][0]["status"] == "verified_and_recorded"


def test_two_faces_competing_for_one_employee(client, admin_token):
    """15/36. Two faces matching the same employee about equally: both ambiguous, no record."""
    a = register(client, admin_token, "FW-001", PERSON_A)
    register(client, admin_token, "FW-002", PERSON_B)
    body = capture(client, admin_token, make_group_image([PERSON_A, PERSON_A_AGAIN])).json()
    results = by_index(body)
    assert results[1]["status"] == results[2]["status"] == "ambiguous"
    assert "Face 2" in results[1]["message"] and "Face 1" in results[2]["message"]
    assert records(a["id"]) == []


def test_clear_winner_keeps_identity_other_face_is_not_reassigned(client, admin_token):
    """15. One face clearly closer keeps the employee; the other is ambiguous, never moved to
    its second-best employee."""
    a = register(client, admin_token, "FW-001", PERSON_A)
    register(client, admin_token, "FW-002", PERSON_B)
    body = capture(client, admin_token, make_group_image([LOOKALIKE_X, PERSON_A])).json()
    results = by_index(body)
    assert results[2]["status"] == "verified_and_recorded" and results[2]["employee_id"] == a["id"]
    assert results[1]["status"] == "ambiguous" and results[1]["employee_id"] is None
    assert len(records(a["id"])) == 1 and len(records()) == 1


def test_inactive_employee_in_frame(client, admin_token):
    """16/30. An inactive employee is recognised but not punched; others are unaffected."""
    a = register(client, admin_token, "FW-001", PERSON_A)
    b = register(client, admin_token, "FW-002", PERSON_B)
    client.patch(f"/api/employees/{a['id']}", headers=auth_header(admin_token), json={"status": "inactive"})
    body = capture(client, admin_token, make_group_image([PERSON_A, PERSON_B])).json()
    results = by_index(body)
    assert results[1]["status"] == "inactive_employee" and results[1]["employee_id"] == a["id"]
    assert results[2]["status"] == "verified_and_recorded"
    assert records(a["id"]) == [] and len(records(b["id"])) == 1
    assert body["status"] == "partial" and body["summary"]["inactive"] == 1


def test_employee_without_face_enrollment(client, admin_token):
    """17. An employee with no registered face cannot be identified."""
    client.post("/api/employees", headers=auth_header(admin_token), json={"emp_code": "FW-009", "name": "No Face"})
    body = capture(client, admin_token, make_group_image([PERSON_A])).json()
    assert body["results"][0]["status"] == "unrecognized"
    assert body["warnings"] == ["No employee has a registered face yet."]
    assert records() == []


@pytest.mark.parametrize(
    "change",
    [
        {"model": "VGG-Face"},  # registered with another model
        {"metric": "euclidean"},  # another distance metric
        {"embedding": [float("nan"), 1.0, 1.0, 1.0]},  # damaged
        {"embedding": [1.0, 2.0]},  # different dimension from the other templates
    ],
)
def test_invalid_or_incompatible_template_never_matches(client, admin_token, change):
    """18. Unusable stored templates are skipped and reported; they never produce a match."""
    register(client, admin_token, "FW-000", PERSON_B)  # a valid template sorted first
    a = register(client, admin_token, "FW-001", PERSON_A)
    db().face_templates.update_one({"employee_id": ObjectId(a["id"])}, {"$set": change})
    body = capture(client, admin_token, make_group_image([PERSON_A])).json()
    assert body["results"][0]["status"] == "unrecognized"
    assert any("registered again" in w for w in body["warnings"])
    assert records(a["id"]) == []


# ---------------------------------------------------------------- attendance (19-32)


def test_single_mode_punch_in_and_out(client, admin_token):
    """19/20. Single-person camera mode identifies the employee and punches in, then out."""
    a = register(client, admin_token, "FW-001", PERSON_A)
    first = capture(client, admin_token, make_group_image([PERSON_A]), mode="single").json()
    assert first["mode"] == "single" and first["results"][0]["status"] == "verified_and_recorded"
    out = capture(client, admin_token, make_group_image([PERSON_A_AGAIN]), action="punch_out", mode="single").json()
    assert out["results"][0]["status"] == "verified_and_recorded" and out["results"][0]["attendance_status"] == "completed"
    stored = records(a["id"])
    assert len(stored) == 1 and stored[0]["status"] == "completed"
    assert stored[0]["punch_out_verification"]["method"] == "identification (single)"


def test_single_mode_rejects_multiple_faces(client, admin_token):
    """21. Single-person mode refuses a photo with more than one usable face."""
    register(client, admin_token, "FW-001", PERSON_A)
    register(client, admin_token, "FW-002", PERSON_B)
    response = capture(client, admin_token, make_group_image([PERSON_A, PERSON_B]), mode="single")
    assert response.status_code == 422 and response.json()["code"] == "MULTIPLE_FACES"
    assert "only one person" in response.json()["detail"]
    assert records() == []


def test_single_mode_poor_quality_face(client, admin_token):
    """Single mode with only an unusable face: a clear quality error, nothing recorded."""
    register(client, admin_token, "FW-001", PERSON_A)
    response = capture(client, admin_token, make_group_image([(PERSON_A, (20, 20))]), mode="single")
    assert response.status_code == 422 and response.json()["code"] == "POOR_FACE_QUALITY"
    assert records() == []


def test_group_processes_employees_independently(client, admin_token):
    """22/35. Several employees in one photo: each punched once, no cross-assignment."""
    employees = [register(client, admin_token, f"FW-00{i}", c) for i, c in enumerate((PERSON_A, PERSON_B, PERSON_C), 1)]
    body = capture(client, admin_token, make_group_image([PERSON_C, PERSON_A, PERSON_B])).json()
    assert body["status"] == "completed" and body["summary"]["recorded"] == 3
    assert [r["employee_id"] for r in body["results"]] == [employees[2]["id"], employees[0]["id"], employees[1]["id"]]
    for employee in employees:
        stored = records(employee["id"])
        assert len(stored) == 1 and stored[0]["emp_code"] == employee["emp_code"]


def test_success_not_rolled_back_when_another_is_already_checked_in(client, admin_token):
    """23. One employee already checked in: the other is still recorded (partial success)."""
    a = register(client, admin_token, "FW-001", PERSON_A)
    b = register(client, admin_token, "FW-002", PERSON_B)
    capture(client, admin_token, make_group_image([PERSON_A]))
    before = records(a["id"])[0]
    body = capture(client, admin_token, make_group_image([PERSON_A, PERSON_B])).json()
    results = by_index(body)
    assert results[1]["status"] == "already_checked_in" and results[1]["employee_id"] == a["id"]
    assert results[2]["status"] == "verified_and_recorded"
    assert body["status"] == "partial" and body["summary"]["already_done"] == 1
    assert records(a["id"]) == [before] and len(records(b["id"])) == 1


def test_duplicate_punch_in_rejected(client, admin_token):
    """25. A second punch-in (new request) is refused per employee; no second record."""
    a = register(client, admin_token, "FW-001", PERSON_A)
    capture(client, admin_token, make_group_image([PERSON_A]))
    again = capture(client, admin_token, make_group_image([PERSON_A_AGAIN])).json()
    assert again["results"][0]["status"] == "already_checked_in" and again["status"] == "none_recorded"
    assert len(records(a["id"])) == 1


def test_punch_out_without_open_session(client, admin_token):
    """26. Punch-out with nothing open: not_checked_in, nothing created or closed."""
    register(client, admin_token, "FW-001", PERSON_A)
    body = capture(client, admin_token, make_group_image([PERSON_A]), action="punch_out").json()
    assert body["results"][0]["status"] == "not_checked_in" and records() == []


def test_duplicate_punch_out_rejected(client, admin_token):
    """27. A second punch-out does not change the closed session."""
    a = register(client, admin_token, "FW-001", PERSON_A)
    capture(client, admin_token, make_group_image([PERSON_A]))
    capture(client, admin_token, make_group_image([PERSON_A]), action="punch_out")
    closed = records(a["id"])[0]
    again = capture(client, admin_token, make_group_image([PERSON_A_AGAIN]), action="punch_out").json()
    assert again["results"][0]["status"] == "not_checked_in"
    assert records(a["id"]) == [closed]


def test_same_idempotency_key_replays_without_duplicates(client, admin_token):
    """28/37. A retry with the same key (e.g. after a network timeout) returns the stored result."""
    a = register(client, admin_token, "FW-001", PERSON_A)
    image, key = make_group_image([PERSON_A, UNREGISTERED]), uuid.uuid4().hex
    first = capture(client, admin_token, image, key=key)
    retry = capture(client, admin_token, image, key=key)
    assert first.status_code == retry.status_code == 200
    assert retry.headers.get("Idempotent-Replayed") == "true"
    assert retry.json() == first.json()
    assert len(records(a["id"])) == 1
    # The stored response is the API response only: no image, embeddings or tokens.
    stored = db().idempotency_keys.find_one()
    assert "embedding" not in str(stored) and "image" not in stored and stored["state"] == "completed"
    assert stored["expires_at"] > stored["created_at"]


def test_idempotency_key_reuse_with_different_payload(client, admin_token):
    """29. The same key with a different photo or action is rejected, not replayed."""
    register(client, admin_token, "FW-001", PERSON_A)
    register(client, admin_token, "FW-002", PERSON_B)
    key = uuid.uuid4().hex
    assert capture(client, admin_token, make_group_image([PERSON_A]), key=key).status_code == 200
    other_photo = capture(client, admin_token, make_group_image([PERSON_B]), key=key)
    assert other_photo.status_code == 422 and other_photo.json()["code"] == "IDEMPOTENCY_KEY_REUSED"
    other_action = capture(client, admin_token, make_group_image([PERSON_A]), action="punch_out", key=key)
    assert other_action.json()["code"] == "IDEMPOTENCY_KEY_REUSED"
    assert len(records()) == 1  # PERSON_B was not punched


def test_idempotency_key_format_and_scope(client, admin_token, employee_with_face):
    """Keys are validated, and scoped per endpoint (the same key on another endpoint is separate)."""
    bad = capture(client, admin_token, make_group_image([PERSON_A]), key="short")
    assert bad.status_code == 422 and bad.json()["code"] == "INVALID_IDEMPOTENCY_KEY"
    key = uuid.uuid4().hex
    assert capture(client, admin_token, make_group_image([PERSON_A]), key=key).status_code == 200
    station = client.post(
        "/api/attendance/punch",
        headers={**auth_header(admin_token), "Idempotency-Key": key},
        data={"employee_id": employee_with_face["id"], "action": "punch_out"},
        files={"image": ("p.jpg", make_image(PERSON_A), "image/jpeg")},
    )
    assert station.status_code == 200, station.text
    assert db().idempotency_keys.count_documents({}) == 2


def test_single_punch_endpoints_are_idempotent(client, admin_token, employee_account):
    """28. The 1:1 station punch and the employee's own punch also honour Idempotency-Key."""
    emp_id = employee_account["employee"]["id"]
    key = uuid.uuid4().hex
    own = {**auth_header(employee_account["token"]), **CSRF, "Idempotency-Key": key}
    files = {"image": ("p.jpg", make_image(PERSON_A), "image/jpeg")}
    first = client.post("/api/me/attendance/punch", headers=own, data={"action": "punch_in"}, files=files)
    files = {"image": ("p.jpg", make_image(PERSON_A), "image/jpeg")}
    retry = client.post("/api/me/attendance/punch", headers=own, data={"action": "punch_in"}, files=files)
    assert first.status_code == retry.status_code == 200
    assert retry.json() == first.json() and retry.headers.get("Idempotent-Replayed") == "true"
    assert len(records(emp_id)) == 1

    # A refused punch releases the key: retrying gives the same refusal, not a stale success.
    key2 = uuid.uuid4().hex
    station = {**auth_header(admin_token), "Idempotency-Key": key2}
    for _ in range(2):
        refused = client.post(
            "/api/attendance/punch", headers=station, data={"employee_id": emp_id, "action": "punch_in"},
            files={"image": ("p.jpg", make_image(PERSON_A), "image/jpeg")},
        )
        assert refused.status_code == 409 and refused.json()["code"] == "ALREADY_PUNCHED_IN"
    assert len(records(emp_id)) == 1


def test_unauthorized_requests_cannot_capture(client, admin_token, user_token):
    """31. No token: 401. A non-administrator account: 403. Nothing recorded."""
    register(client, admin_token, "FW-001", PERSON_A)
    image = make_group_image([PERSON_A])
    for path in ("/api/attendance/capture", "/api/attendance/capture/detect"):
        anonymous = client.post(path, data={"action": "punch_in"}, files={"image": ("g.png", image, "image/png")})
        assert anonymous.status_code == 401
        worker = client.post(path, headers=auth_header(user_token), data={"action": "punch_in"},
                             files={"image": ("g.png", image, "image/png")})
        assert worker.status_code == 403
    assert records() == []


def test_client_supplied_identity_is_ignored(client, admin_token):
    """The client cannot choose who is punched: extra form fields are ignored."""
    a = register(client, admin_token, "FW-001", PERSON_A)
    b = register(client, admin_token, "FW-002", PERSON_B)
    body = capture(
        client, admin_token, make_group_image([PERSON_A]),
        extra={"employee_id": b["id"], "status": "verified_and_recorded", "distance": "0"},
    ).json()
    assert body["results"][0]["employee_id"] == a["id"]
    assert records(b["id"]) == [] and len(records(a["id"])) == 1


def test_response_never_exposes_biometric_data(client, admin_token):
    """No embeddings or match distances in the capture response."""
    register(client, admin_token, "FW-001", PERSON_A)
    response = capture(client, admin_token, make_group_image([PERSON_A, UNREGISTERED]))
    assert "embedding" not in response.text and "distance" not in response.text


def test_database_failure_for_one_employee_is_isolated(client, admin_token, monkeypatch):
    """32. A write failure for one employee: that face reports processing_failed (nothing saved),
    the other employee's committed punch is still reported as recorded."""
    a = register(client, admin_token, "FW-001", PERSON_A)
    b = register(client, admin_token, "FW-002", PERSON_B)
    real_commit = group_attendance.commit_punch

    def failing_commit(database, employee, *args):
        if str(employee["_id"]) == a["id"]:
            raise OperationFailure("simulated write failure")
        return real_commit(database, employee, *args)

    monkeypatch.setattr(group_attendance, "commit_punch", failing_commit)
    body = capture(client, admin_token, make_group_image([PERSON_A, PERSON_B])).json()
    results = by_index(body)
    assert results[1]["status"] == "processing_failed" and results[1]["recorded_at"] is None
    assert results[2]["status"] == "verified_and_recorded"
    assert body["status"] == "partial" and body["summary"]["failed"] == 1
    assert records(a["id"]) == [] and len(records(b["id"])) == 1


def test_database_failure_before_matching_is_not_a_success(client, admin_token, monkeypatch):
    """32. If face data cannot be loaded, the request fails: no success, no partial writes."""
    register(client, admin_token, "FW-001", PERSON_A)

    def broken(*_args, **_kwargs):
        raise OperationFailure("simulated read failure")

    monkeypatch.setattr(group_attendance, "load_candidates", broken)
    key = uuid.uuid4().hex
    with pytest.raises(OperationFailure):  # TestClient re-raises; in production the handler returns 500
        capture(client, admin_token, make_group_image([PERSON_A]), key=key)
    assert records() == []
    assert db().idempotency_keys.count_documents({}) == 0  # released: the client can retry


def test_failure_to_store_idempotent_response_still_reports_committed_punch(client, admin_token, monkeypatch):
    """A committed punch is never reported as failed because the replay record could not be saved."""
    a = register(client, admin_token, "FW-001", PERSON_A)
    from app.services import idempotency

    def broken_complete(self, response):
        raise OperationFailure("simulated write failure")

    monkeypatch.setattr(idempotency.Guard, "complete", broken_complete)
    response = capture(client, admin_token, make_group_image([PERSON_A]), key=uuid.uuid4().hex)
    assert response.status_code == 200 and response.json()["results"][0]["status"] == "verified_and_recorded"
    assert len(records(a["id"])) == 1


def test_audit_entry_for_capture(client, admin_token):
    """Recorded captures leave an audit entry with employee codes only (no names or images)."""
    register(client, admin_token, "FW-001", PERSON_A, name="Asha Rao")
    capture(client, admin_token, make_group_image([PERSON_A, UNREGISTERED]))
    entry = db().audit_logs.find_one({"action": "attendance.capture"})
    assert entry and "FW-001" in entry["summary"] and "Asha" not in entry["summary"]
    assert "2 face(s)" in entry["summary"]


def test_liveness_failure_is_reported_per_face(client, admin_token):
    """A face flagged by the anti-spoofing check is not punched; other faces are."""
    register(client, admin_token, "FW-001", SPOOF_FACE)
    b = register(client, admin_token, "FW-002", PERSON_B)
    body = capture(client, admin_token, make_group_image([SPOOF_FACE, PERSON_B])).json()
    results = by_index(body)
    assert results[1]["status"] == "verification_failed" and results[1]["employee_id"] is None
    assert results[2]["status"] == "verified_and_recorded" and len(records()) == 1 == len(records(b["id"]))


# ---------------------------------------------------------------- concurrency (33-38)


class BarrierEngine(FakeFaceEngine):
    """Holds every request at the barrier after face analysis so that all of them check the
    attendance state at the same moment."""

    def __init__(self, parties: int):
        self.barrier = threading.Barrier(parties, timeout=20)

    def analyze_faces(self, rgb_image):
        faces = super().analyze_faces(rgb_image)
        self.barrier.wait()
        return faces


def _parallel(client, token, image, action, parties):
    use_engine(BarrierEngine(parties))
    with ThreadPoolExecutor(max_workers=parties) as pool:
        responses = list(pool.map(lambda _: capture(client, token, image, action=action), range(parties)))
    use_engine(FakeFaceEngine())
    assert all(r.status_code == 200 for r in responses), [r.text for r in responses]
    return [r.json()["results"][0]["status"] for r in responses]


def test_simultaneous_punch_ins_one_transition(client, admin_token):
    """33. Simultaneous punch-ins for one employee: exactly one is recorded."""
    a = register(client, admin_token, "FW-001", PERSON_A)
    statuses = _parallel(client, admin_token, make_group_image([PERSON_A]), "punch_in", 6)
    assert statuses.count("verified_and_recorded") == 1
    assert set(statuses) == {"verified_and_recorded", "already_checked_in"}
    assert len(records(a["id"])) == 1


def test_simultaneous_punch_outs_one_closure(client, admin_token):
    """34. Simultaneous punch-outs for one open session: exactly one closes it."""
    a = register(client, admin_token, "FW-001", PERSON_A)
    capture(client, admin_token, make_group_image([PERSON_A]))
    statuses = _parallel(client, admin_token, make_group_image([PERSON_A]), "punch_out", 6)
    assert statuses.count("verified_and_recorded") == 1
    assert set(statuses) == {"verified_and_recorded", "not_checked_in"}
    stored = records(a["id"])
    assert len(stored) == 1 and stored[0]["status"] == "completed"


def test_concurrent_frames_with_different_employees(client, admin_token):
    """35. Two photos processed at the same time, with different people: no cross-assignment."""
    a = register(client, admin_token, "FW-001", PERSON_A)
    b = register(client, admin_token, "FW-002", PERSON_B)
    c = register(client, admin_token, "FW-003", PERSON_C)
    frames = [make_group_image([PERSON_A, PERSON_B]), make_group_image([PERSON_C, UNREGISTERED])]
    use_engine(BarrierEngine(2))
    with ThreadPoolExecutor(max_workers=2) as pool:
        bodies = [r.json() for r in pool.map(lambda image: capture(client, admin_token, image), frames)]
    use_engine(FakeFaceEngine())
    assert [r["employee_id"] for r in bodies[0]["results"]] == [a["id"], b["id"]]
    assert [r["employee_id"] for r in bodies[1]["results"]] == [c["id"], None]
    assert {len(records(e["id"])) for e in (a, b, c)} == {1} and len(records()) == 3


def test_retry_while_first_request_in_progress(client, admin_token):
    """37. A retry that arrives while the first attempt is still running is told to wait;
    an attempt that died long ago is taken over and processed."""
    from datetime import timedelta

    from app.services.idempotency import fingerprint
    from app.utils_time import utcnow

    a = register(client, admin_token, "FW-001", PERSON_A)
    image, key = make_group_image([PERSON_A]), uuid.uuid4().hex
    admin_id = db().users.find_one({"role": "admin"})["_id"]
    db().idempotency_keys.insert_one({
        "_id": f"{admin_id}:station-capture:{key}",
        "request_hash": fingerprint("punch_in", "multi", image=image),
        "state": "in_progress", "response": None,
        "created_at": utcnow(), "expires_at": utcnow() + timedelta(hours=1),
    })
    waiting = capture(client, admin_token, image, key=key)
    assert waiting.status_code == 409 and waiting.json()["code"] == "REQUEST_IN_PROGRESS"
    assert records() == []
    db().idempotency_keys.update_one({}, {"$set": {"created_at": utcnow() - timedelta(minutes=5)}})
    taken_over = capture(client, admin_token, image, key=key)
    assert taken_over.status_code == 200 and taken_over.json()["results"][0]["status"] == "verified_and_recorded"
    assert len(records(a["id"])) == 1


def test_unique_index_conflict_is_reported_gracefully(client, admin_token, monkeypatch):
    """38. When a concurrent request wins between the state check and the write, the unique index
    rejects the insert and the face reports already_checked_in (no error, no second record)."""
    a = register(client, admin_token, "FW-001", PERSON_A)
    capture(client, admin_token, make_group_image([PERSON_A]))
    monkeypatch.setattr(group_attendance, "check_transition", lambda *args: None)  # stale state read
    body = capture(client, admin_token, make_group_image([PERSON_A])).json()
    assert body["results"][0]["status"] == "already_checked_in"
    assert len(records(a["id"])) == 1


def test_conditional_close_conflict_is_reported_gracefully(client, admin_token, monkeypatch):
    """38. Punch-out whose session was closed by another request after the check: the
    conditional update matches nothing and the face reports not_checked_in."""
    a = register(client, admin_token, "FW-001", PERSON_A)
    capture(client, admin_token, make_group_image([PERSON_A]))
    real_check = attendance_service.check_transition

    def check_then_lose_race(database, employee, action, now):
        session = real_check(database, employee, action, now)
        database.attendance.update_one({"_id": session["_id"]}, {"$set": {"status": "completed", "punch_out_at": now}})
        return session

    monkeypatch.setattr(group_attendance, "check_transition", check_then_lose_race)
    body = capture(client, admin_token, make_group_image([PERSON_A]), action="punch_out").json()
    assert body["results"][0]["status"] == "not_checked_in" and body["status"] == "none_recorded"
    assert records(a["id"])[0]["punch_out_verification"] is None  # not overwritten


# ------------------------------------------- registered and unregistered faces in one frame


@pytest.mark.parametrize("registered_first_in_photo", [True, False], ids=["A-left", "A-right"])
@pytest.mark.parametrize("detector_reversed", [False, True], ids=["detector-ltr", "detector-rtl"])
def test_registered_and_unregistered_faces_in_same_frame(client, admin_token, registered_first_in_photo, detector_reversed):
    """Required: Face A (registered, active, eligible) and Face B (no acceptable match) together.

    Runs with A on either side of the photo and with the detector reporting faces in either
    order, so the outcome cannot depend on which person is found first."""
    a = register(client, admin_token, "FW-001", PERSON_A, name="Asha Rao")
    register(client, admin_token, "FW-002", PERSON_B)  # another enrolled employee, not in the photo
    engine = FakeFaceEngine()
    engine.reverse_order = detector_reversed
    use_engine(engine)

    layout = [PERSON_A, UNREGISTERED] if registered_first_in_photo else [UNREGISTERED, PERSON_A]
    image, key = make_group_image(layout), uuid.uuid4().hex
    response = capture(client, admin_token, image, key=key)
    assert response.status_code == 200, response.text
    body = response.json()

    # 1. Both faces detected and returned separately, each with its own box.
    assert body["faces_detected"] == 2 and len(body["results"]) == 2
    a_index, b_index = (1, 2) if registered_first_in_photo else (2, 1)
    results = by_index(body)
    face_a, face_b = results[a_index], results[b_index]
    assert face_a["bounding_box"] != face_b["bounding_box"]
    assert (face_a["bounding_box"]["x"] < face_b["bounding_box"]["x"]) == registered_first_in_photo

    # 2. Face A's attendance operation succeeded exactly once.
    assert face_a["status"] == "verified_and_recorded"
    assert face_a["employee_id"] == a["id"] and face_a["employee_name"] == "Asha Rao"
    assert len(records(a["id"])) == 1

    # 3. Face B is unrecognized, with no identity attached.
    assert face_b["status"] == "unrecognized"
    assert face_b["employee_id"] is None and face_b["employee_name"] is None and face_b["recorded_at"] is None

    # 4. No attendance record (or employee / face record) was created for Face B.
    assert len(records()) == 1
    assert db().employees.count_documents({}) == 2 and db().face_templates.count_documents({}) == 2

    # 5. No duplicate record for Face A; 6. partial success reported.
    assert body["status"] == "partial"
    assert body["summary"]["recorded"] == 1 and body["summary"]["unrecognized"] == 1

    # 7. Repeating the same request does not duplicate Face A's operation.
    replay = capture(client, admin_token, image, key=key)
    assert replay.status_code == 200 and replay.json() == body
    # ... and a new request (new key, e.g. the operator taps "Punch in" again) is refused per employee.
    again = capture(client, admin_token, image, key=uuid.uuid4().hex).json()
    assert by_index(again)[a_index]["status"] == "already_checked_in"
    assert by_index(again)[b_index]["status"] == "unrecognized"
    assert len(records(a["id"])) == 1 and len(records()) == 1


def test_registered_already_checked_in_with_unregistered(client, admin_token):
    """Scenario 2: already checked in + unregistered: no duplicate, state unaffected."""
    a = register(client, admin_token, "FW-001", PERSON_A)
    capture(client, admin_token, make_group_image([PERSON_A]))
    before = records(a["id"])
    body = capture(client, admin_token, make_group_image([UNREGISTERED, PERSON_A])).json()
    assert [r["status"] for r in body["results"]] == ["unrecognized", "already_checked_in"]
    assert body["status"] == "none_recorded" and records(a["id"]) == before


def test_registered_punch_out_with_unregistered(client, admin_token):
    """Scenario 3: punch-out allowed for the registered employee; nothing touched for the other."""
    a = register(client, admin_token, "FW-001", PERSON_A)
    capture(client, admin_token, make_group_image([PERSON_A]))
    body = capture(client, admin_token, make_group_image([PERSON_A, UNREGISTERED]), action="punch_out").json()
    assert [r["status"] for r in body["results"]] == ["verified_and_recorded", "unrecognized"]
    assert body["status"] == "partial"
    assert len(records()) == 1 and records(a["id"])[0]["status"] == "completed"


def test_several_registered_and_one_unregistered(client, admin_token):
    """Scenario 4: three registered (one already in) + one unregistered: valid ones preserved."""
    a = register(client, admin_token, "FW-001", PERSON_A)
    b = register(client, admin_token, "FW-002", PERSON_B)
    c = register(client, admin_token, "FW-003", PERSON_C)
    capture(client, admin_token, make_group_image([PERSON_C]))
    body = capture(client, admin_token, make_group_image([PERSON_A, UNREGISTERED, PERSON_B, PERSON_C])).json()
    assert [r["status"] for r in body["results"]] == [
        "verified_and_recorded", "unrecognized", "verified_and_recorded", "already_checked_in",
    ]
    assert body["status"] == "partial" and body["summary"] == {
        "recorded": 2, "already_done": 1, "not_checked_in": 0, "unrecognized": 1, "ambiguous": 0, "poor_quality": 0, "inactive": 0, "failed": 0,
    }
    assert [len(records(e["id"])) for e in (a, b, c)] == [1, 1, 1]


def test_unregistered_face_resembling_employees_is_not_forced(client, admin_token):
    """Scenario 5: a weak match is unrecognized; a face between two employees is ambiguous."""
    x = register(client, admin_token, "FW-001", LOOKALIKE_X)
    register(client, admin_token, "FW-002", LOOKALIKE_Y)
    body = capture(client, admin_token, make_group_image([BETWEEN_X_AND_Y, WEAK_MATCH_FOR_X, LOOKALIKE_X])).json()
    statuses = [r["status"] for r in body["results"]]
    assert statuses[0] == "ambiguous"
    assert statuses[1] == "unrecognized"
    assert statuses[2] == "verified_and_recorded" and body["results"][2]["employee_id"] == x["id"]
    assert len(records()) == 1
