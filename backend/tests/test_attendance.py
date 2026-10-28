from datetime import date, timedelta

from app.db import get_db
from app.routers.attendance import csv_safe as _csv_safe
from app.utils_time import local_date_str, utcnow
from tests.conftest import NO_FACE, PERSON_A, PERSON_A_AGAIN, PERSON_B, auth_header, make_image, seed_session, set_policy


def _punch(client, token, employee_id, action, color=PERSON_A_AGAIN):
    return client.post(
        "/api/attendance/punch",
        headers=auth_header(token),
        data={"employee_id": employee_id, "action": action},
        files={"image": ("probe.jpg", make_image(color), "image/jpeg")},
    )


def test_full_punch_cycle(client, admin_token, employee_with_face):
    emp_id = employee_with_face["id"]

    punch_in = _punch(client, admin_token, emp_id, "punch_in")
    assert punch_in.status_code == 200, punch_in.text
    record = punch_in.json()["attendance"]
    assert record["status"] == "open"
    assert record["punch_date"] == local_date_str()
    assert record["punch_in_verification"]["verified"] is True
    assert record["punch_in_verification"]["distance"] <= record["punch_in_verification"]["threshold"]

    status = client.get(f"/api/attendance/employee/{emp_id}/status", headers=auth_header(admin_token)).json()
    assert status["open_session"]["id"] == record["id"]

    punch_out = _punch(client, admin_token, emp_id, "punch_out")
    assert punch_out.status_code == 200, punch_out.text
    closed = punch_out.json()["attendance"]
    assert closed["id"] == record["id"]
    assert closed["status"] == "completed"
    assert closed["punch_out_at"] >= closed["punch_in_at"]


def test_duplicate_punch_in_rejected(client, admin_token, employee_with_face):
    emp_id = employee_with_face["id"]
    assert _punch(client, admin_token, emp_id, "punch_in").status_code == 200
    again = _punch(client, admin_token, emp_id, "punch_in")
    assert again.status_code == 409 and again.json()["code"] == "ALREADY_PUNCHED_IN"
    assert get_db().attendance.count_documents({}) == 1


def test_database_blocks_second_open_session(client, employee_with_face):
    """Even if two requests pass the pre-check simultaneously, the index rejects the second insert."""
    from bson import ObjectId
    from pymongo.errors import DuplicateKeyError

    now = utcnow()
    doc = {"employee_id": ObjectId(employee_with_face["id"]), "status": "open", "punch_in_at": now}
    get_db().attendance.insert_one(dict(doc))
    try:
        get_db().attendance.insert_one(dict(doc))
        raised = False
    except DuplicateKeyError:
        raised = True
    assert raised


def test_punch_out_without_punch_in(client, admin_token, employee_with_face):
    response = _punch(client, admin_token, employee_with_face["id"], "punch_out")
    assert response.status_code == 409 and response.json()["code"] == "NOT_PUNCHED_IN"


def test_double_punch_out_rejected(client, admin_token, employee_with_face):
    emp_id = employee_with_face["id"]
    _punch(client, admin_token, emp_id, "punch_in")
    assert _punch(client, admin_token, emp_id, "punch_out").status_code == 200
    second = _punch(client, admin_token, emp_id, "punch_out")
    assert second.status_code == 409 and second.json()["code"] == "NOT_PUNCHED_IN"


def test_face_mismatch_records_nothing(client, admin_token, employee_with_face):
    response = _punch(client, admin_token, employee_with_face["id"], "punch_in", color=PERSON_B)
    assert response.status_code == 422
    body = response.json()
    assert body["code"] == "FACE_NOT_MATCHED"
    assert body["distance"] > body["threshold"]
    assert get_db().attendance.count_documents({}) == 0


def test_no_face_in_probe(client, admin_token, employee_with_face):
    response = _punch(client, admin_token, employee_with_face["id"], "punch_in", color=NO_FACE)
    assert response.status_code == 422 and response.json()["code"] == "NO_FACE"
    assert get_db().attendance.count_documents({}) == 0


def test_employee_without_face_cannot_punch(client, admin_token):
    employee = client.post(
        "/api/employees", headers=auth_header(admin_token), json={"emp_code": "FW-900", "name": "No Face Yet"}
    ).json()
    response = _punch(client, admin_token, employee["id"], "punch_in")
    assert response.status_code == 409 and response.json()["code"] == "NO_FACE_REGISTERED"


def test_inactive_employee_cannot_punch_in_but_can_close(client, admin_token, employee_with_face):
    emp_id = employee_with_face["id"]
    assert _punch(client, admin_token, emp_id, "punch_in").status_code == 200
    client.patch(f"/api/employees/{emp_id}", headers=auth_header(admin_token), json={"status": "inactive"})

    # The open session can still be closed, and history is preserved.
    assert _punch(client, admin_token, emp_id, "punch_out").status_code == 200
    blocked = _punch(client, admin_token, emp_id, "punch_in")
    assert blocked.status_code == 409 and blocked.json()["code"] == "EMPLOYEE_INACTIVE"
    assert client.get("/api/attendance", headers=auth_header(admin_token)).json()["total"] == 1


def test_punch_out_before_punch_in_time_rejected(client, admin_token, employee_with_face):
    emp_id = employee_with_face["id"]
    _punch(client, admin_token, emp_id, "punch_in")
    # Simulate a clock problem: stored punch-in is in the future.
    get_db().attendance.update_one({"status": "open"}, {"$set": {"punch_in_at": utcnow() + timedelta(hours=1)}})
    response = _punch(client, admin_token, emp_id, "punch_out")
    assert response.status_code == 409 and response.json()["code"] == "INVALID_TIME_ORDER"


def test_records_filter_and_pagination(client, admin_token, employee_with_face):
    emp_id = employee_with_face["id"]
    today = date.fromisoformat(local_date_str())
    for back in (3, 2, 1):
        seed_session(employee_with_face, (today - timedelta(days=back)).isoformat(), "09:00", "17:00")
    assert _punch(client, admin_token, emp_id, "punch_in").status_code == 200

    headers = auth_header(admin_token)
    all_rows = client.get("/api/attendance", headers=headers).json()
    assert all_rows["total"] == 4
    assert all_rows["items"][0]["status"] == "open"  # newest first
    assert client.get("/api/attendance", headers=headers, params={"status": "open"}).json()["total"] == 1
    assert client.get("/api/attendance", headers=headers, params={"status": "completed"}).json()["total"] == 3

    page = client.get("/api/attendance", headers=headers, params={"page": 2, "page_size": 3}).json()
    assert len(page["items"]) == 1 and page["page"] == 2

    oldest_first = client.get("/api/attendance", headers=headers, params={"sort": "punch_date", "order": "asc"}).json()
    assert oldest_first["items"][0]["punch_date"] == (today - timedelta(days=3)).isoformat()

    day = today.isoformat()
    assert client.get("/api/attendance", headers=headers, params={"from": day, "to": day}).json()["total"] == 1
    assert client.get("/api/attendance", headers=headers, params={"to": "2000-01-01"}).json()["total"] == 0
    assert client.get("/api/attendance", headers=headers, params={"search": "worker one"}).json()["total"] == 4
    assert client.get("/api/attendance", headers=headers, params={"search": "nobody"}).json()["total"] == 0

    bad_range = client.get("/api/attendance", headers=headers, params={"from": "2026-02-01", "to": "2026-01-01"})
    assert bad_range.status_code == 422 and bad_range.json()["code"] == "INVALID_RANGE"
    bad_date = client.get("/api/attendance", headers=headers, params={"from": "31-12-2026"})
    assert bad_date.status_code == 422


def test_rename_updates_history(client, admin_token, employee_with_face):
    emp_id = employee_with_face["id"]
    _punch(client, admin_token, emp_id, "punch_in")
    client.patch(f"/api/employees/{emp_id}", headers=auth_header(admin_token), json={"name": "Renamed Person"})
    rows = client.get("/api/attendance", headers=auth_header(admin_token)).json()["items"]
    assert rows[0]["employee_name"] == "Renamed Person"


def test_csv_export_and_formula_injection(client, admin_token):
    headers = auth_header(admin_token)
    employee = client.post("/api/employees", headers=headers, json={"emp_code": "FW-777", "name": "Normal Name"}).json()
    client.post(
        f"/api/employees/{employee['id']}/face",
        headers=headers,
        files={"image": ("f.jpg", make_image(PERSON_A), "image/jpeg")},
    )
    _punch(client, admin_token, employee["id"], "punch_in")
    # Names cannot normally start with '=', so plant one directly to test the export guard.
    get_db().attendance.update_one({}, {"$set": {"employee_name": "=HYPERLINK(\"http://x\")"}})

    response = client.get("/api/attendance/export.csv", headers=headers)
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/csv")
    lines = response.text.strip().splitlines()
    assert lines[0].startswith("Employee ID")
    assert "'=HYPERLINK" in lines[1]

    assert _csv_safe("+1") == "'+1" and _csv_safe("-5") == "'-5" and _csv_safe("@x") == "'@x"
    assert _csv_safe("Safe") == "Safe"


def test_dashboard_counts_match_records(client, admin_token, employee_with_face):
    headers = auth_header(admin_token)
    set_policy(client, admin_token)  # every day is a working day; no fixed hours
    second = client.post("/api/employees", headers=headers, json={"emp_code": "FW-002", "name": "Test Worker Two"}).json()
    client.post(
        f"/api/employees/{second['id']}/face",
        headers=headers,
        files={"image": ("f.jpg", make_image(PERSON_B), "image/jpeg")},
    )
    client.post("/api/employees", headers=headers, json={"emp_code": "FW-003", "name": "Not In Yet"})
    client.post("/api/employees", headers=headers, json={"emp_code": "FW-004", "name": "Inactive Worker", "status": "inactive"})

    _punch(client, admin_token, employee_with_face["id"], "punch_in")
    _punch(client, admin_token, employee_with_face["id"], "punch_out")
    _punch(client, admin_token, second["id"], "punch_in", color=PERSON_B)

    summary = client.get("/api/dashboard/summary", headers=headers).json()
    assert summary["date"] == summary["today"] == local_date_str()
    assert summary["day_state"] == "in_progress"  # no work end configured
    assert summary["total_employees"] == 4
    assert summary["active_employees"] == 3
    assert summary["inactive_employees"] == 1
    assert summary["expected"] == 3
    assert summary["present"] == 2
    assert summary["checked_in_now"] == 1
    assert summary["completed"] == 1
    assert summary["not_yet_in"] == 1
    assert summary["absent"] is None  # the day has not ended, so nobody is absent yet
    assert summary["late"] is None and summary["late_tracking"] is False
    assert summary["attendance_rate"] == round(100 * 2 / 3, 1)
    assert summary["active_with_face"] == 2
    assert len(summary["trend"]) == 7 and summary["trend"][-1]["present"] == 2
    events = [a["event"] for a in summary["recent_activity"]]
    assert sorted(events) == ["punch_in", "punch_out"]


def test_filter_by_exact_employee(client, admin_token, employee_with_face):
    headers = auth_header(admin_token)
    other = client.post("/api/employees", headers=headers, json={"emp_code": "FW-0010", "name": "Similar Code"}).json()
    client.post(f"/api/employees/{other['id']}/face", headers=headers, files={"image": ("f.jpg", make_image(PERSON_B), "image/jpeg")})
    _punch(client, admin_token, employee_with_face["id"], "punch_in")
    _punch(client, admin_token, other["id"], "punch_in", color=PERSON_B)

    rows = client.get("/api/attendance", headers=headers, params={"employee_id": employee_with_face["id"]}).json()
    assert rows["total"] == 1 and rows["items"][0]["employee_id"] == employee_with_face["id"]
    assert client.get("/api/attendance", headers=headers, params={"employee_id": "bad"}).status_code == 404


def test_one_session_per_day(client, admin_token, employee_with_face):
    """After punching out, a second punch-in the same day is refused and nothing is written."""
    emp = employee_with_face["id"]
    assert _punch(client, admin_token, emp, "punch_in").status_code == 200
    assert _punch(client, admin_token, emp, "punch_out").status_code == 200
    again = _punch(client, admin_token, emp, "punch_in")
    assert again.status_code == 409 and again.json()["code"] == "ALREADY_COMPLETED_TODAY"
    assert get_db().attendance.count_documents({}) == 1
    status = client.get(f"/api/attendance/employee/{emp}/status", headers=auth_header(admin_token)).json()
    assert status["state"] == "completed" and status["next_action"] is None


def test_database_blocks_second_session_same_day(client, employee_with_face):
    from pymongo.errors import DuplicateKeyError

    day = local_date_str()
    seed_session(employee_with_face, day, "08:00", "09:00")
    try:
        seed_session(employee_with_face, day, "10:00", "11:00")
        raised = False
    except DuplicateKeyError:
        raised = True
    assert raised
