"""Employee self-service (/api/me) and role boundaries."""

from datetime import date, timedelta

from app.db import get_db
from app.utils_time import local_date_str
from tests.conftest import PERSON_A_AGAIN, PERSON_B, WORKER, auth_header, make_image, seed_session, set_policy


def _my_punch(client, token, action, color=PERSON_A_AGAIN, extra=None):
    return client.post(
        "/api/me/attendance/punch",
        headers=auth_header(token),
        data={"action": action, **(extra or {})},
        files={"image": ("probe.jpg", make_image(color), "image/jpeg")},
    )


def test_linked_account_shows_employee(client, employee_account):
    me = client.get("/api/auth/me", headers=auth_header(employee_account["token"])).json()
    assert me["role"] == "user"
    assert me["employee"]["emp_code"] == employee_account["employee"]["emp_code"]


def test_employee_punch_cycle_updates_status(client, employee_account):
    token = employee_account["token"]
    status = client.get("/api/me/attendance/status", headers=auth_header(token)).json()
    assert status["state"] == "not_started" and status["next_action"] == "punch_in"

    punched = _my_punch(client, token, "punch_in")
    assert punched.status_code == 200, punched.text
    status = client.get("/api/me/attendance/status", headers=auth_header(token)).json()
    assert status["state"] == "on_shift" and status["next_action"] == "punch_out"
    assert status["today_session"]["punch_in_at"] == punched.json()["attendance"]["punch_in_at"]

    assert _my_punch(client, token, "punch_in").json()["code"] == "ALREADY_PUNCHED_IN"
    assert _my_punch(client, token, "punch_out").status_code == 200
    status = client.get("/api/me/attendance/status", headers=auth_header(token)).json()
    assert status["state"] == "completed" and status["next_action"] is None
    assert status["today_session"]["duration_minutes"] is not None
    assert _my_punch(client, token, "punch_in").json()["code"] == "ALREADY_COMPLETED_TODAY"


def test_employee_id_from_client_is_ignored(client, admin_token, employee_account):
    """Sending another employee's ID cannot punch for them: the server uses the linked employee."""
    headers = auth_header(admin_token)
    other = client.post("/api/employees", headers=headers, json={"emp_code": "FW-555", "name": "Someone Else"}).json()
    client.post(f"/api/employees/{other['id']}/face", headers=headers, files={"image": ("f.jpg", make_image(PERSON_B), "image/jpeg")})

    response = _my_punch(client, employee_account["token"], "punch_in", color=PERSON_B, extra={"employee_id": other["id"]})
    assert response.status_code == 422 and response.json()["code"] == "FACE_NOT_MATCHED"
    assert get_db().attendance.count_documents({}) == 0


def test_employee_sees_only_own_history_and_photo(client, admin_token, employee_account):
    headers = auth_header(admin_token)
    other = client.post("/api/employees", headers=headers, json={"emp_code": "FW-556", "name": "Other Person"}).json()
    yesterday = (date.fromisoformat(local_date_str()) - timedelta(days=1)).isoformat()
    seed_session(employee_account["employee"], yesterday, "09:00", "17:30")
    seed_session(other, yesterday, "09:00", "17:00")

    mine = client.get("/api/me/attendance", headers=auth_header(employee_account["token"])).json()
    assert mine["total"] == 1 and mine["items"][0]["employee_id"] == employee_account["employee"]["id"]
    assert mine["items"][0]["duration_minutes"] == 510

    token = auth_header(employee_account["token"])
    assert client.get(f"/api/employees/{employee_account['employee']['id']}/photo", headers=token).status_code == 200
    assert client.get(f"/api/employees/{other['id']}/photo", headers=token).status_code == 403


def test_employee_cannot_use_admin_endpoints(client, employee_account):
    token = auth_header(employee_account["token"])
    emp = employee_account["employee"]["id"]
    forbidden = [
        ("get", "/api/employees"),
        ("get", "/api/attendance"),
        ("get", "/api/attendance/export.csv"),
        ("get", f"/api/attendance/employee/{emp}/status"),
        ("get", "/api/dashboard/summary"),
        ("get", "/api/reports/monthly"),
        ("get", "/api/users"),
        ("get", "/api/settings/attendance-policy"),
        ("get", "/api/audit-logs"),
    ]
    for method, path in forbidden:
        response = getattr(client, method)(path, headers=token)
        assert response.status_code == 403, path
    station = client.post(
        "/api/attendance/punch",
        headers=token,
        data={"employee_id": emp, "action": "punch_in"},
        files={"image": ("p.jpg", make_image(PERSON_A_AGAIN), "image/jpeg")},
    )
    assert station.status_code == 403
    # Changing one's own role through the users API is impossible.
    me = client.get("/api/auth/me", headers=token).json()
    assert client.patch(f"/api/users/{me['id']}", headers=token, json={"role": "admin"}).status_code == 403


def test_unlinked_user_gets_clear_message(client, user_token):
    response = client.get("/api/me/attendance/status", headers=auth_header(user_token))
    assert response.status_code == 403 and response.json()["code"] == "NO_EMPLOYEE_LINK"


def test_linking_rules(client, admin_token, employee_with_face, employee_account):
    headers = auth_header(admin_token)
    # One account per employee.
    second = client.post("/api/users", headers=headers, json={
        "username": "worker2", "full_name": "Second Account", "password": "SecondPass#123",
        "role": "user", "employee_id": employee_with_face["id"]})
    assert second.status_code == 409 and second.json()["code"] == "EMPLOYEE_ALREADY_LINKED"
    # Administrators are never linked.
    admin_linked = client.post("/api/users", headers=headers, json={
        "username": "boss2", "full_name": "Admin Two", "password": "AdminTwoPass#1",
        "role": "admin", "employee_id": employee_with_face["id"]})
    assert admin_linked.status_code == 422
    # The employee shows its account.
    employee = client.get(f"/api/employees/{employee_with_face['id']}", headers=headers).json()
    assert employee["account"]["username"] == WORKER["username"]
    # Unlinking ends the account's sessions.
    user_id = employee_account["user"]["id"]
    assert client.patch(f"/api/users/{user_id}", headers=headers, json={"employee_id": ""}).status_code == 200
    assert client.get("/api/auth/me", headers=auth_header(employee_account["token"])).status_code == 401


def test_month_summary(client, admin_token, employee_account):
    set_policy(client, admin_token)  # all days working, no hours
    employee = employee_account["employee"]
    today = date.fromisoformat(local_date_str())
    first = today.replace(day=1)
    # Registered at the start of last month so every day of this month counts.
    from tests.conftest import backdate_employee

    backdate_employee(employee["id"], days=today.day + 31)
    worked = []
    for offset in range((today - first).days):
        d = first + timedelta(days=offset)
        if offset % 2 == 0:
            seed_session(employee, d.isoformat(), "09:00", "17:00")
            worked.append(d)
    summary = client.get("/api/me/attendance/summary", headers=auth_header(employee_account["token"])).json()
    elapsed = (today - first).days  # ended days before today
    assert summary["month"] == today.strftime("%Y-%m")
    assert summary["working_days"] == elapsed + 1  # today counts as a working day in progress
    assert summary["present_days"] == len(worked)
    assert summary["absent_days"] == elapsed - len(worked)
    assert summary["total_minutes"] == 480 * len(worked)
    assert summary["late_days"] is None


def test_saving_unchanged_link_keeps_sessions(client, admin_token, employee_account):
    user_id = employee_account["user"]["id"]
    same = client.patch(f"/api/users/{user_id}", headers=auth_header(admin_token),
                        json={"full_name": "Renamed Worker", "employee_id": employee_account["employee"]["id"]})
    assert same.status_code == 200
    assert client.get("/api/auth/me", headers=auth_header(employee_account["token"])).status_code == 200
