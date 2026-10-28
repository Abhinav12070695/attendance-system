from app.db import get_db
from tests.conftest import NO_FACE, PERSON_A, TWO_FACES, auth_header, make_image


def _create(client, token, **overrides):
    payload = {"emp_code": "fw-100", "name": "  Test   Worker  ", **overrides}
    return client.post("/api/employees", headers=auth_header(token), json=payload)


def test_create_employee_normalises_and_masks(client, admin_token):
    response = _create(client, admin_token, aadhaar="2345 6789 0123")
    assert response.status_code == 201
    body = response.json()
    assert body["emp_code"] == "FW-100"
    assert body["name"] == "Test Worker"
    assert body["aadhaar_masked"] == "XXXX XXXX 0123"
    assert "aadhaar" not in body and "aadhaar_hash" not in body

    stored = get_db().employees.find_one({"emp_code": "FW-100"})
    assert "234567890123" not in str(stored)  # the plaintext number is never stored
    assert len(stored["aadhaar_hash"]) == 64


def test_duplicate_employee_id_rejected(client, admin_token):
    assert _create(client, admin_token).status_code == 201
    duplicate = _create(client, admin_token, emp_code="FW-100", name="Someone Else")
    assert duplicate.status_code == 409
    assert duplicate.json()["code"] == "EMP_CODE_EXISTS"


def test_invalid_employee_input(client, admin_token):
    assert _create(client, admin_token, emp_code="bad id!").status_code == 422
    assert _create(client, admin_token, aadhaar="123456789012").status_code == 422  # starts with 1
    assert _create(client, admin_token, aadhaar="23456").status_code == 422
    assert _create(client, admin_token, name="X").status_code == 422


def test_user_role_cannot_view_or_edit_employees(client, admin_token, user_token):
    employee = _create(client, admin_token).json()
    user_headers = auth_header(user_token)
    # Employees see only their own data through /api/me; the employee register is admin-only.
    assert client.get("/api/employees", headers=user_headers).status_code == 403
    assert client.get(f"/api/employees/{employee['id']}", headers=user_headers).status_code == 403
    assert client.get(f"/api/employees/{employee['id']}/photo", headers=user_headers).status_code == 403
    assert _create(client, user_token, emp_code="FW-200").status_code == 403
    assert client.patch(f"/api/employees/{employee['id']}", headers=user_headers, json={"name": "Hacked"}).status_code == 403
    face = client.post(
        f"/api/employees/{employee['id']}/face",
        headers=user_headers,
        files={"image": ("f.jpg", make_image(PERSON_A), "image/jpeg")},
    )
    assert face.status_code == 403


def test_edit_search_and_deactivate(client, admin_token):
    headers = auth_header(admin_token)
    employee = _create(client, admin_token).json()
    _create(client, admin_token, emp_code="FW-101", name="Another Person")

    edited = client.patch(f"/api/employees/{employee['id']}", headers=headers, json={"name": "Renamed Worker"})
    assert edited.status_code == 200 and edited.json()["name"] == "Renamed Worker"

    assert client.get("/api/employees", headers=headers, params={"search": "renamed"}).json()["total"] == 1
    assert client.get("/api/employees", headers=headers, params={"search": "fw-10"}).json()["total"] == 2

    deactivated = client.patch(f"/api/employees/{employee['id']}", headers=headers, json={"status": "inactive"})
    assert deactivated.json()["status"] == "inactive"
    assert client.get("/api/employees", headers=headers, params={"status": "inactive"}).json()["total"] == 1
    # Soft deactivation: the record still exists.
    assert client.get(f"/api/employees/{employee['id']}", headers=headers).status_code == 200


def test_clear_aadhaar(client, admin_token):
    employee = _create(client, admin_token, aadhaar="234567890123").json()
    cleared = client.patch(f"/api/employees/{employee['id']}", headers=auth_header(admin_token), json={"aadhaar": ""})
    assert cleared.json()["aadhaar_masked"] is None


def test_regex_search_is_escaped(client, admin_token):
    _create(client, admin_token)
    response = client.get("/api/employees", headers=auth_header(admin_token), params={"search": ".*"})
    assert response.status_code == 200 and response.json()["total"] == 0


def test_photo_upload_and_download(client, admin_token):
    headers = auth_header(admin_token)
    employee = _create(client, admin_token).json()
    uploaded = client.post(
        f"/api/employees/{employee['id']}/photo",
        headers=headers,
        files={"image": ("p.png", make_image(PERSON_A, "PNG"), "image/png")},
    )
    assert uploaded.status_code == 200 and uploaded.json()["has_photo"] is True
    photo = client.get(f"/api/employees/{employee['id']}/photo", headers=headers)
    assert photo.status_code == 200 and photo.headers["content-type"] == "image/jpeg"
    assert photo.content.startswith(b"\xff\xd8\xff")


def test_image_validation(client, admin_token):
    headers = auth_header(admin_token)
    employee = _create(client, admin_token).json()
    url = f"/api/employees/{employee['id']}/photo"

    not_image = client.post(url, headers=headers, files={"image": ("x.jpg", b"GIF89a fake", "image/jpeg")})
    assert not_image.status_code == 415
    corrupt = client.post(url, headers=headers, files={"image": ("x.jpg", b"\xff\xd8\xff" + b"0" * 100, "image/jpeg")})
    assert corrupt.status_code == 422 and corrupt.json()["code"] == "INVALID_IMAGE"
    empty = client.post(url, headers=headers, files={"image": ("x.jpg", b"", "image/jpeg")})
    assert empty.status_code == 422
    huge = client.post(url, headers=headers, files={"image": ("x.jpg", b"\xff\xd8\xff" + b"0" * (6 * 1024 * 1024), "image/jpeg")})
    assert huge.status_code == 413


def test_face_registration_errors_save_nothing(client, admin_token):
    headers = auth_header(admin_token)
    employee = _create(client, admin_token).json()
    url = f"/api/employees/{employee['id']}/face"

    no_face = client.post(url, headers=headers, files={"image": ("f.jpg", make_image(NO_FACE), "image/jpeg")})
    assert no_face.status_code == 422 and no_face.json()["code"] == "NO_FACE"
    many = client.post(url, headers=headers, files={"image": ("f.jpg", make_image(TWO_FACES), "image/jpeg")})
    assert many.status_code == 422 and many.json()["code"] == "MULTIPLE_FACES"
    assert get_db().face_templates.count_documents({}) == 0

    ok = client.post(url, headers=headers, files={"image": ("f.jpg", make_image(PERSON_A), "image/jpeg")})
    assert ok.status_code == 200
    assert ok.json()["has_face"] is True and ok.json()["has_photo"] is True
    template = get_db().face_templates.find_one({})
    assert template["model"] == "Facenet512" and template["metric"] == "cosine"
    assert "embedding" not in ok.text  # face data never leaves the server


def test_unknown_employee_id(client, admin_token):
    headers = auth_header(admin_token)
    assert client.get("/api/employees/not-an-id", headers=headers).status_code == 404
    assert client.get("/api/employees/64b7f0f0f0f0f0f0f0f0f0f0", headers=headers).status_code == 404
