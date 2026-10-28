"""Monthly report, employee sorting/filters and the face pre-check."""

import csv
import io
from datetime import date, timedelta

from app.utils_time import local_date_str
from tests.conftest import NO_FACE, PERSON_A, TWO_FACES, auth_header, backdate_employee, make_image, seed_session, set_policy


def test_monthly_report_figures_and_csv(client, admin_token, employee_with_face):
    headers = auth_header(admin_token)
    today = date.fromisoformat(local_date_str())
    # Use the previous month: it has fully ended, so every figure is final.
    first = (today.replace(day=1) - timedelta(days=1)).replace(day=1)
    month = first.strftime("%Y-%m")
    set_policy(client, admin_token, work_start="09:30", grace_minutes=0)
    backdate_employee(employee_with_face["id"], days=(today - first).days + 5)

    seed_session(employee_with_face, first.isoformat(), "09:00", "17:00")  # on time, 8 h
    seed_session(employee_with_face, (first + timedelta(days=1)).isoformat(), "10:00", "16:00")  # late, 6 h
    seed_session(employee_with_face, (first + timedelta(days=2)).isoformat(), "09:00", status="incomplete")

    report = client.get("/api/reports/monthly", headers=headers, params={"month": month}).json()
    assert report["month"] == month and report["late_tracking"] is True
    row = report["items"][0]
    days_in_month = ((first.replace(day=28) + timedelta(days=4)).replace(day=1) - first).days
    assert row["emp_code"] == "FW-001"
    assert row["working_days"] == days_in_month
    assert row["present_days"] == 3
    assert row["absent_days"] == days_in_month - 3
    assert row["incomplete_days"] == 1
    assert row["late_days"] == 1
    assert row["total_minutes"] == 14 * 60
    assert row["average_minutes"] == 7 * 60
    assert row["attendance_rate"] == round(300 / days_in_month, 1)
    assert report["totals"]["present_days"] == 3

    exported = client.get("/api/reports/monthly.csv", headers=headers, params={"month": month})
    assert exported.status_code == 200 and exported.headers["content-type"].startswith("text/csv")
    rows = list(csv.reader(io.StringIO(exported.text)))
    assert rows[0][0] == "Employee ID" and rows[1][0] == "FW-001" and rows[1][8] == "14.00"
    assert rows[-1][1] == "All employees"

    bad = client.get("/api/reports/monthly", headers=headers, params={"month": "2026-13"})
    assert bad.status_code == 422


def test_report_skips_people_not_on_the_books(client, admin_token, employee_with_face):
    headers = auth_header(admin_token)
    old_month = "2001-01"
    report = client.get("/api/reports/monthly", headers=headers, params={"month": old_month}).json()
    assert report["items"] == [] and report["total"] == 0


def test_employee_list_sorting_and_filters(client, admin_token, employee_with_face):
    headers = auth_header(admin_token)
    client.post("/api/employees", headers=headers, json={"emp_code": "FW-002", "name": "Aaron Adams"})
    client.post("/api/employees", headers=headers, json={"emp_code": "FW-003", "name": "Zara Zed", "status": "inactive"})

    by_name = client.get("/api/employees", headers=headers, params={"sort": "name"}).json()["items"]
    assert [e["name"] for e in by_name] == ["Aaron Adams", "Test Worker One", "Zara Zed"]
    newest = client.get("/api/employees", headers=headers, params={"sort": "created_at", "order": "desc"}).json()["items"]
    assert newest[0]["emp_code"] == "FW-003"
    missing = client.get("/api/employees", headers=headers, params={"face": "missing"}).json()
    assert missing["total"] == 2
    registered = client.get("/api/employees", headers=headers, params={"face": "registered"}).json()
    assert [e["emp_code"] for e in registered["items"]] == ["FW-001"]
    assert client.get("/api/employees", headers=headers, params={"sort": "password"}).status_code == 422


def test_face_precheck(client, admin_token):
    headers = auth_header(admin_token)

    def check(color):
        return client.post("/api/employees/face-check", headers=headers, files={"image": ("f.jpg", make_image(color), "image/jpeg")})

    ok = check(PERSON_A)
    assert ok.status_code == 200 and ok.json()["ok"] is True
    assert any("small" in w for w in ok.json()["warnings"])  # 64 px test image
    assert "embedding" not in ok.text
    assert check(NO_FACE).json()["code"] == "NO_FACE"
    assert check(TWO_FACES).json()["code"] == "MULTIPLE_FACES"
    not_image = client.post("/api/employees/face-check", headers=headers, files={"image": ("f.txt", b"hello", "text/plain")})
    assert not_image.status_code == 415
