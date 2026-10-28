from tests.conftest import auth_header


def test_user_role_cannot_manage_users(client, user_token):
    headers = auth_header(user_token)
    assert client.get("/api/users", headers=headers).status_code == 403
    escalate = client.post(
        "/api/users",
        headers=headers,
        json={"username": "sneaky", "full_name": "Sneaky Admin", "password": "SneakyPass#1", "role": "admin"},
    )
    assert escalate.status_code == 403
    assert escalate.json()["code"] == "FORBIDDEN"


def test_create_and_search_users(client, admin_token):
    headers = auth_header(admin_token)
    created = client.post(
        "/api/users",
        headers=headers,
        json={"username": "Supervisor1", "full_name": "Site Supervisor", "email": "Sup@Example.com", "password": "SupervisorPass1", "role": "admin"},
    )
    assert created.status_code == 201
    assert created.json()["username"] == "supervisor1"
    assert created.json()["email"] == "sup@example.com"
    assert created.json()["role"] == "admin"

    found = client.get("/api/users", headers=headers, params={"search": "site"}).json()
    assert found["total"] == 1
    assert client.get("/api/users", headers=headers, params={"role": "admin"}).json()["total"] == 2


def test_duplicate_username_and_email(client, admin_token):
    headers = auth_header(admin_token)
    payload = {"username": "dup", "full_name": "Dup User", "email": "dup@example.com", "password": "DupPassword1"}
    assert client.post("/api/users", headers=headers, json=payload).status_code == 201
    same_name = client.post("/api/users", headers=headers, json={**payload, "email": "other@example.com"})
    assert same_name.status_code == 409 and same_name.json()["code"] == "USERNAME_TAKEN"
    same_email = client.post("/api/users", headers=headers, json={**payload, "username": "dup2"})
    assert same_email.status_code == 409 and same_email.json()["code"] == "EMAIL_TAKEN"


def test_cannot_lock_out_self_or_last_admin(client, admin_token):
    headers = auth_header(admin_token)
    me = client.get("/api/auth/me", headers=headers).json()

    demote_self = client.patch(f"/api/users/{me['id']}", headers=headers, json={"role": "user"})
    assert demote_self.status_code == 409 and demote_self.json()["code"] == "SELF_LOCKOUT"
    deactivate_self = client.patch(f"/api/users/{me['id']}", headers=headers, json={"is_active": False})
    assert deactivate_self.status_code == 409


def test_last_admin_rule_with_two_admins(client, admin_token):
    headers = auth_header(admin_token)
    second = client.post(
        "/api/users",
        headers=headers,
        json={"username": "admin2", "full_name": "Second Admin", "password": "SecondAdmin#1", "role": "admin"},
    ).json()
    # Demoting the other admin is fine while this admin remains.
    ok = client.patch(f"/api/users/{second['id']}", headers=headers, json={"role": "user"})
    assert ok.status_code == 200 and ok.json()["role"] == "user"


def test_deactivated_user_loses_access(client, admin_token, user_token):
    headers = auth_header(admin_token)
    operator = client.get("/api/users", headers=headers, params={"search": "operator"}).json()["items"][0]
    deactivated = client.patch(f"/api/users/{operator['id']}", headers=headers, json={"is_active": False})
    assert deactivated.status_code == 200 and deactivated.json()["is_active"] is False

    assert client.get("/api/auth/me", headers=auth_header(user_token)).status_code == 401
    relogin = client.post("/api/auth/login", json={"username": "operator", "password": "OperatorPass#1"})
    assert relogin.status_code == 401


def test_admin_can_reset_password(client, admin_token, user_token):
    headers = auth_header(admin_token)
    operator = client.get("/api/users", headers=headers, params={"search": "operator"}).json()["items"][0]
    client.patch(f"/api/users/{operator['id']}", headers=headers, json={"password": "BrandNewPass#9"})
    assert client.post("/api/auth/login", json={"username": "operator", "password": "OperatorPass#1"}).status_code == 401
    assert client.post("/api/auth/login", json={"username": "operator", "password": "BrandNewPass#9"}).status_code == 200
