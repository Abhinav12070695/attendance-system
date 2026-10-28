"""End-to-end acceptance scenarios from the project brief, run through the real API.

Scenario 12 (layouts at mobile, tablet and desktop widths) is covered by the Playwright
suite in frontend/e2e/responsive.spec.ts."""

from app.db import get_db
from tests.conftest import ADMIN, PERSON_A, PERSON_A_AGAIN, PERSON_B, auth_header, make_image

WORKER_LOGIN = {"username": "ravi.k", "password": "RaviField#2026"}


def _photo(color):
    return {"image": ("photo.jpg", make_image(color), "image/jpeg")}


def test_acceptance_scenarios(client):
    db = get_db()

    # 1. A fresh database allows secure first-admin creation (and only once).
    assert client.get("/api/auth/setup-status").json()["setup_required"] is True
    setup = client.post("/api/auth/setup", json=ADMIN)
    assert setup.status_code == 201
    assert client.post("/api/auth/setup", json={**ADMIN, "username": "second"}).status_code == 409
    assert db.users.find_one({"username": "admin"})["password_hash"].startswith("$2b$12$")

    # 2. The administrator can log in and register an employee (with face and account).
    login = client.post("/api/auth/login", json={"username": ADMIN["username"], "password": ADMIN["password"]})
    admin = auth_header(login.json()["access_token"])
    employee = client.post("/api/employees", headers=admin, json={"emp_code": "FW-101", "name": "Ravi Kumar"}).json()
    assert client.post("/api/employees/face-check", headers=admin, files=_photo(PERSON_A)).json()["ok"] is True
    assert client.post(f"/api/employees/{employee['id']}/face", headers=admin, files=_photo(PERSON_A)).status_code == 200
    account = client.post("/api/users", headers=admin, json={
        **WORKER_LOGIN, "full_name": "Ravi Kumar", "role": "user", "employee_id": employee["id"]})
    assert account.status_code == 201

    # 3. An enrolled employee can authenticate and see only their own dashboard.
    worker_login = client.post("/api/auth/login", json=WORKER_LOGIN)
    worker = auth_header(worker_login.json()["access_token"])
    assert worker_login.json()["user"]["employee"]["emp_code"] == "FW-101"
    status = client.get("/api/me/attendance/status", headers=worker).json()
    assert status["employee"]["id"] == employee["id"] and status["next_action"] == "punch_in"
    assert client.get("/api/dashboard/summary", headers=worker).status_code == 403

    def punch(action, color=PERSON_A_AGAIN):
        return client.post("/api/me/attendance/punch", headers=worker, data={"action": action}, files=_photo(color))

    # 7a. A failed face verification does not create an attendance record.
    failed = punch("punch_in", PERSON_B)
    assert failed.status_code == 422 and failed.json()["code"] == "FACE_NOT_MATCHED"
    assert db.attendance.count_documents({}) == 0

    # 4. A valid verification records a punch-in.
    punched_in = punch("punch_in")
    assert punched_in.status_code == 200 and punched_in.json()["attendance"]["status"] == "open"

    # 5. A duplicate punch-in is rejected.
    assert punch("punch_in").json()["code"] == "ALREADY_PUNCHED_IN"
    assert db.attendance.count_documents({}) == 1

    # 7b. A failed verification does not close the open session.
    assert punch("punch_out", PERSON_B).status_code == 422
    assert db.attendance.find_one({})["status"] == "open"

    # 6. A valid punch-out closes the open session.
    punched_out = punch("punch_out")
    assert punched_out.status_code == 200
    assert punched_out.json()["attendance"]["id"] == punched_in.json()["attendance"]["id"]
    assert punched_out.json()["attendance"]["status"] == "completed"

    # 8. The administrator sees the saved attendance record.
    records = client.get("/api/attendance", headers=admin).json()
    assert records["total"] == 1 and records["items"][0]["emp_code"] == "FW-101"
    assert client.get("/api/dashboard/summary", headers=admin).json()["present"] == 1

    # 9. An inactive employee cannot perform new attendance operations.
    client.patch(f"/api/employees/{employee['id']}", headers=admin, json={"status": "inactive"})
    db.attendance.delete_many({})  # clear today's record so only the inactive rule applies
    db.attendance.insert_one({**records_doc(employee), "punch_date": "2026-01-05", "day_key": f"{employee['id']}:2026-01-05"})
    blocked = punch("punch_in")
    assert blocked.status_code == 409 and blocked.json()["code"] == "EMPLOYEE_INACTIVE"
    assert client.get("/api/me/attendance/status", headers=worker).json()["next_action"] is None

    # 10. Historical attendance remains available after deactivation.
    assert client.get("/api/attendance", headers=admin).json()["total"] == 1
    assert client.get("/api/me/attendance", headers=worker).json()["total"] == 1

    # 11. Direct API calls cannot bypass role permissions.
    assert client.post("/api/employees", headers=worker, json={"emp_code": "FW-999", "name": "Sneaky"}).status_code == 403
    assert client.get("/api/users", headers=worker).status_code == 403
    me = client.get("/api/auth/me", headers=worker).json()
    assert client.patch(f"/api/users/{me['id']}", headers=worker, json={"role": "admin"}).status_code == 403
    assert client.post("/api/attendance/punch", headers=worker,
                       data={"employee_id": employee["id"], "action": "punch_in"}, files=_photo(PERSON_A)).status_code == 403
    assert client.get("/api/employees").status_code == 401


def records_doc(employee: dict) -> dict:
    from datetime import datetime, timezone

    from bson import ObjectId

    at = datetime(2026, 1, 5, 4, 0, tzinfo=timezone.utc)
    return {
        "employee_id": ObjectId(employee["id"]),
        "emp_code": employee["emp_code"],
        "employee_name": employee["name"],
        "status": "completed",
        "punch_in_at": at,
        "punch_out_at": at.replace(hour=12),
        "punch_in_verification": None,
        "punch_out_verification": None,
        "correction": None,
        "created_at": at,
        "updated_at": at,
    }
