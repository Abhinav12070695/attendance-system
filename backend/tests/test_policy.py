"""Attendance policy, day classification, incomplete sessions, corrections and the audit log."""

from datetime import date, datetime, timedelta

from bson import ObjectId

from app.db import get_db
from app.utils_time import local_date_str, local_timezone, utcnow
from tests.conftest import PERSON_A_AGAIN, auth_header, backdate_employee, make_image, seed_session, set_policy


def _today() -> date:
    return date.fromisoformat(local_date_str())


def _punch(client, token, employee_id, action):
    return client.post(
        "/api/attendance/punch",
        headers=auth_header(token),
        data={"employee_id": employee_id, "action": action},
        files={"image": ("p.jpg", make_image(PERSON_A_AGAIN), "image/jpeg")},
    )


def test_policy_defaults_and_validation(client, admin_token):
    headers = auth_header(admin_token)
    policy = client.get("/api/settings/attendance-policy", headers=headers).json()
    assert policy["working_days"] == [0, 1, 2, 3, 4, 5] and policy["work_start"] is None

    bad = [
        {"work_start": "9:30"},
        {"work_start": "18:00", "work_end": "09:00"},
        {"working_days": []},
        {"working_days": [7]},
        {"grace_minutes": -1},
        {"max_session_hours": 30},
        {"holidays": [{"date": "2026-01-26", "name": "Republic Day"}, {"date": "2026-01-26", "name": "Again"}]},
    ]
    base = {"work_start": None, "work_end": None, "grace_minutes": 10, "working_days": [0, 1, 2, 3, 4], "holidays": [], "max_session_hours": 16}
    for change in bad:
        response = client.put("/api/settings/attendance-policy", headers=headers, json={**base, **change})
        assert response.status_code == 422, change

    saved = set_policy(client, admin_token, work_start="09:30", work_end="18:00", working_days=[0, 1, 2, 3, 4],
                       holidays=[{"date": "2026-08-15", "name": "Independence Day"}])
    assert saved["work_start"] == "09:30" and saved["holidays"][0]["name"] == "Independence Day"
    assert get_db().audit_logs.count_documents({"action": "settings.update"}) == 1


def test_late_arrival_and_absence_for_past_day(client, admin_token, employee_with_face):
    headers = auth_header(admin_token)
    yesterday = _today() - timedelta(days=1)
    set_policy(client, admin_token, work_start="09:30", work_end="18:00", grace_minutes=10)
    backdate_employee(employee_with_face["id"])
    on_time = client.post("/api/employees", headers=headers, json={"emp_code": "FW-010", "name": "On Time"}).json()
    absent = client.post("/api/employees", headers=headers, json={"emp_code": "FW-011", "name": "Absent One"}).json()
    backdate_employee(on_time["id"])
    backdate_employee(absent["id"])

    seed_session(employee_with_face, yesterday.isoformat(), "09:55", "18:05")  # 25 min late
    seed_session(on_time, yesterday.isoformat(), "09:38", "18:00")  # within grace

    summary = client.get("/api/dashboard/summary", headers=headers, params={"date": yesterday.isoformat()}).json()
    assert summary["day_state"] == "ended"
    assert summary["expected"] == 3 and summary["present"] == 2
    assert summary["absent"] == 1 and summary["not_yet_in"] is None
    assert summary["late"] == 1 and summary["late_tracking"] is True
    assert summary["checked_in_now"] is None  # only shown for today
    assert summary["attendance_rate"] == round(200 / 3, 1)

    rows = client.get("/api/attendance", headers=headers, params={"from": yesterday.isoformat()}).json()["items"]
    late = {r["emp_code"]: r["late_minutes"] for r in rows}
    assert late == {"FW-001": 25, "FW-010": 0}


def test_non_working_day_and_holiday_have_no_absences(client, admin_token, employee_with_face):
    headers = auth_header(admin_token)
    yesterday = _today() - timedelta(days=1)
    backdate_employee(employee_with_face["id"])
    others = [d for d in range(7) if d != yesterday.weekday()]
    set_policy(client, admin_token, working_days=others)
    summary = client.get("/api/dashboard/summary", headers=headers, params={"date": yesterday.isoformat()}).json()
    assert summary["day_state"] == "non_working" and summary["absent"] is None and summary["attendance_rate"] is None

    set_policy(client, admin_token, holidays=[{"date": yesterday.isoformat(), "name": "Test Holiday"}])
    summary = client.get("/api/dashboard/summary", headers=headers, params={"date": yesterday.isoformat()}).json()
    assert summary["day_state"] == "holiday" and summary["holiday_name"] == "Test Holiday" and summary["absent"] is None


def test_today_is_not_absent_until_work_end(client, admin_token, employee_with_face):
    headers = auth_header(admin_token)
    now_local = datetime.now(local_timezone())
    if now_local.hour == 23 and now_local.minute >= 58 or now_local.hour == 0 and now_local.minute < 2:
        return  # avoid the midnight boundary
    set_policy(client, admin_token, work_end="23:59")
    in_progress = client.get("/api/dashboard/summary", headers=headers).json()
    assert in_progress["day_state"] == "in_progress" and in_progress["absent"] is None and in_progress["not_yet_in"] == 1

    set_policy(client, admin_token, work_start="00:00", work_end="00:01")
    ended = client.get("/api/dashboard/summary", headers=headers).json()
    assert ended["day_state"] == "ended" and ended["absent"] == 1 and ended["not_yet_in"] is None


def test_future_dashboard_date_rejected(client, admin_token):
    tomorrow = (_today() + timedelta(days=1)).isoformat()
    response = client.get("/api/dashboard/summary", headers=auth_header(admin_token), params={"date": tomorrow})
    assert response.status_code == 422 and response.json()["code"] == "FUTURE_DATE"


def test_stale_open_session_becomes_incomplete(client, admin_token, employee_with_face):
    headers = auth_header(admin_token)
    two_days_ago = (_today() - timedelta(days=2)).isoformat()
    seed_session(employee_with_face, two_days_ago, "09:00")  # never punched out
    rows = client.get("/api/attendance", headers=headers).json()["items"]
    assert rows[0]["status"] == "incomplete" and rows[0]["duration_minutes"] is None
    # The employee can work again today.
    assert _punch(client, admin_token, employee_with_face["id"], "punch_in").status_code == 200
    assert client.get("/api/attendance", headers=headers, params={"status": "incomplete"}).json()["total"] == 1


def test_overnight_session_can_be_closed_next_day(client, admin_token, employee_with_face):
    yesterday = _today() - timedelta(days=1)
    doc = seed_session(employee_with_face, yesterday.isoformat(), "09:00")
    # Make it recent enough (started 10 hours ago) to still be open under the 16 h rule.
    get_db().attendance.update_one({"_id": doc["_id"]}, {"$set": {"punch_in_at": utcnow() - timedelta(hours=10)}})
    blocked = _punch(client, admin_token, employee_with_face["id"], "punch_in")
    assert blocked.status_code == 409 and blocked.json()["code"] == "PREVIOUS_SESSION_OPEN"
    closed = _punch(client, admin_token, employee_with_face["id"], "punch_out")
    assert closed.status_code == 200
    assert closed.json()["attendance"]["punch_date"] == yesterday.isoformat()
    assert closed.json()["attendance"]["duration_minutes"] >= 599


def test_admin_correction_of_missing_punch_out(client, admin_token, user_token, employee_with_face):
    headers = auth_header(admin_token)
    day = (_today() - timedelta(days=2)).isoformat()
    doc = seed_session(employee_with_face, day, "09:00")
    client.get("/api/attendance", headers=headers)  # sweep: now incomplete
    attendance_id = str(doc["_id"])
    punch_in = get_db().attendance.find_one({"_id": doc["_id"]})["punch_in_at"]

    def correct(token, out, note="Forgot to punch out; confirmed by supervisor"):
        return client.post(f"/api/attendance/{attendance_id}/correct", headers=auth_header(token),
                           json={"punch_out_at": out, "note": note})

    assert correct(user_token, (punch_in + timedelta(hours=8)).isoformat()).status_code == 403
    assert correct(admin_token, (punch_in - timedelta(hours=1)).isoformat()).json()["code"] == "INVALID_TIME_ORDER"
    assert correct(admin_token, (punch_in + timedelta(hours=30)).isoformat()).json()["code"] in ("SESSION_TOO_LONG", "FUTURE_TIME")
    assert correct(admin_token, (punch_in + timedelta(hours=8)).replace(tzinfo=None).isoformat()).status_code == 422
    assert correct(admin_token, (punch_in + timedelta(hours=8)).isoformat(), note="x").status_code == 422

    ok = correct(admin_token, (punch_in + timedelta(hours=8)).isoformat())
    assert ok.status_code == 200, ok.text
    body = ok.json()
    assert body["status"] == "completed" and body["duration_minutes"] == 480
    assert body["correction"]["previous_status"] == "incomplete" and body["correction"]["by_name"] == "Test Admin"
    assert correct(admin_token, (punch_in + timedelta(hours=9)).isoformat()).json()["code"] == "ALREADY_COMPLETED"
    assert client.get("/api/attendance", headers=headers, params={"status": "corrected"}).json()["total"] == 1
    entry = get_db().audit_logs.find_one({"action": "attendance.correct"})
    assert entry and "FW-001" in entry["summary"]


def test_audit_log_lists_admin_actions_without_secrets(client, admin_token, employee_with_face, employee_account):
    headers = auth_header(admin_token)
    client.patch(f"/api/employees/{employee_with_face['id']}", headers=headers, json={"status": "inactive", "aadhaar": "234567890123"})
    logs = client.get("/api/audit-logs", headers=headers).json()
    actions = [i["action"] for i in logs["items"]]
    for expected in ("auth.setup", "employee.create", "face.enroll", "user.create", "employee.deactivate"):
        assert expected in actions, expected
    text = str(logs)
    assert "234567890123" not in text and "password" not in text.lower().replace("password reset", "")
    filtered = client.get("/api/audit-logs", headers=headers, params={"action": "employee"}).json()
    assert all(i["action"].startswith("employee") for i in filtered["items"])


def test_deactivation_records_date_and_keeps_history(client, admin_token, employee_with_face):
    headers = auth_header(admin_token)
    yesterday = (_today() - timedelta(days=1)).isoformat()
    seed_session(employee_with_face, yesterday, "09:00", "17:00")
    updated = client.patch(f"/api/employees/{employee_with_face['id']}", headers=headers, json={"status": "inactive"}).json()
    assert updated["deactivated_at"] is not None
    assert client.get("/api/attendance", headers=headers).json()["total"] == 1
    stored = get_db().employees.find_one({"_id": ObjectId(employee_with_face["id"])})
    assert stored["deactivated_at"] is not None
    reactivated = client.patch(f"/api/employees/{employee_with_face['id']}", headers=headers, json={"status": "active"}).json()
    assert reactivated["deactivated_at"] is None
