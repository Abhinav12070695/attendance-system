import re
import threading

from bson import ObjectId
from fastapi import APIRouter, Depends, Query
from pymongo import ASCENDING
from pymongo.database import Database
from pymongo.errors import DuplicateKeyError

from app.deps import get_database, require_admin
from app.errors import AppError
from app.schemas import UserCreate, UserList, UserPublic, UserUpdate
from app.security import hash_password
from app.serializers import parse_object_id, user_out
from app.services import audit
from app.services.sessions import revoke_user_sessions
from app.utils_time import utcnow

router = APIRouter(prefix="/users", tags=["users"])

# Serialises admin-count checks so two concurrent requests cannot both remove the last admin.
_admin_guard = threading.Lock()


def _employees_by_id(db: Database, ids: list[ObjectId]) -> dict[ObjectId, dict]:
    if not ids:
        return {}
    return {e["_id"]: e for e in db.employees.find({"_id": {"$in": ids}})}


def _out(db: Database, doc: dict) -> dict:
    employee = db.employees.find_one({"_id": doc["employee_id"]}) if doc.get("employee_id") else None
    return user_out(doc, employee)


def _linkable_employee(db: Database, employee_id: str, exclude_user: ObjectId | None = None) -> dict:
    oid = parse_object_id(employee_id)
    employee = db.employees.find_one({"_id": oid})
    if employee is None:
        raise AppError(404, "EMPLOYEE_NOT_FOUND", "The selected employee does not exist.")
    query: dict = {"employee_id": oid}
    if exclude_user is not None:
        query["_id"] = {"$ne": exclude_user}
    other = db.users.find_one(query, {"username": 1})
    if other is not None:
        raise AppError(409, "EMPLOYEE_ALREADY_LINKED", f"Employee {employee['emp_code']} already has the account '{other['username']}'.")
    return employee


@router.get("", response_model=UserList)
def list_users(
    search: str = Query(default="", max_length=64),
    role: str | None = Query(default=None, pattern="^(admin|user)$"),
    is_active: bool | None = None,
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    _admin: dict = Depends(require_admin),
    db: Database = Depends(get_database),
) -> dict:
    query: dict = {}
    if search.strip():
        pattern = re.escape(search.strip())
        query["$or"] = [
            {"username": {"$regex": pattern, "$options": "i"}},
            {"full_name": {"$regex": pattern, "$options": "i"}},
            {"email": {"$regex": pattern, "$options": "i"}},
        ]
    if role:
        query["role"] = role
    if is_active is not None:
        query["is_active"] = is_active

    total = db.users.count_documents(query)
    docs = list(db.users.find(query).sort("username", ASCENDING).skip((page - 1) * page_size).limit(page_size))
    employees = _employees_by_id(db, [d["employee_id"] for d in docs if d.get("employee_id")])
    return {
        "items": [user_out(d, employees.get(d.get("employee_id"))) for d in docs],
        "total": total,
        "page": page,
        "page_size": page_size,
    }


@router.post("", response_model=UserPublic, status_code=201)
def create_user(
    body: UserCreate,
    admin: dict = Depends(require_admin),
    db: Database = Depends(get_database),
) -> dict:
    if db.users.find_one({"username": body.username}, {"_id": 1}) is not None:
        raise AppError(409, "USERNAME_TAKEN", "That username is already taken.", errors=[
            {"field": "username", "message": "That username is already taken."}
        ])
    if body.email and db.users.find_one({"email": body.email}, {"_id": 1}) is not None:
        raise AppError(409, "EMAIL_TAKEN", "That email address is already in use.", errors=[
            {"field": "email", "message": "That email address is already in use."}
        ])
    employee = _linkable_employee(db, body.employee_id) if body.employee_id else None

    now = utcnow()
    try:
        result = db.users.insert_one(
            {
                "username": body.username,
                "full_name": body.full_name,
                "email": body.email,
                "password_hash": hash_password(body.password),
                "role": body.role,
                "is_active": True,
                "employee_id": employee["_id"] if employee else None,
                "token_version": 0,
                "created_at": now,
                "updated_at": now,
                "last_login_at": None,
            }
        )
    except DuplicateKeyError:
        raise AppError(409, "USERNAME_OR_EMAIL_TAKEN", "That username, email or employee is already in use.")
    linked = f", linked to {employee['emp_code']}" if employee else ""
    audit.record(db, admin, "user.create", f"Created {body.role} account '{body.username}'{linked}.", "user", result.inserted_id)
    return _out(db, db.users.find_one({"_id": result.inserted_id}))


@router.get("/{user_id}", response_model=UserPublic)
def get_user(
    user_id: str,
    _admin: dict = Depends(require_admin),
    db: Database = Depends(get_database),
) -> dict:
    doc = db.users.find_one({"_id": parse_object_id(user_id)})
    if doc is None:
        raise AppError(404, "USER_NOT_FOUND", "User not found.")
    return _out(db, doc)


@router.patch("/{user_id}", response_model=UserPublic)
def update_user(
    user_id: str,
    body: UserUpdate,
    admin: dict = Depends(require_admin),
    db: Database = Depends(get_database),
) -> dict:
    oid = parse_object_id(user_id)
    # Only fields the client actually sent; explicit nulls are ignored except for email (clears it).
    changes = {
        k: v
        for k, v in body.model_dump(exclude_unset=True).items()
        if v is not None or k == "email"
    }

    with _admin_guard:
        target = db.users.find_one({"_id": oid})
        if target is None:
            raise AppError(404, "USER_NOT_FOUND", "User not found.")

        new_role = changes.get("role", target["role"])
        new_active = changes.get("is_active", target["is_active"])

        if oid == admin["_id"] and (new_role != "admin" or not new_active):
            raise AppError(
                409,
                "SELF_LOCKOUT",
                "You cannot remove your own administrator role or deactivate your own account.",
            )

        removes_admin = target["role"] == "admin" and target["is_active"] and (
            new_role != "admin" or not new_active
        )
        if removes_admin:
            other_admins = db.users.count_documents(
                {"role": "admin", "is_active": True, "_id": {"$ne": oid}}
            )
            if other_admins == 0:
                raise AppError(409, "LAST_ADMIN", "At least one active administrator must remain.")

        update: dict = {"updated_at": utcnow()}
        notes: list[str] = []
        if "employee_id" in changes:
            current_link = target.get("employee_id")
            if changes["employee_id"]:
                employee = _linkable_employee(db, changes["employee_id"], exclude_user=oid)
                if employee["_id"] != current_link:
                    update["employee_id"] = employee["_id"]
                    notes.append(f"linked to {employee['emp_code']}")
            elif current_link is not None:
                update["employee_id"] = None
                notes.append("unlinked from employee")
        linked_after = update.get("employee_id", target.get("employee_id"))
        if new_role == "admin" and linked_after:
            raise AppError(409, "ADMIN_CANNOT_LINK", "Administrator accounts cannot be linked to an employee. Unlink it first.")

        if "full_name" in changes:
            update["full_name"] = changes["full_name"]
        if "email" in changes:
            update["email"] = changes["email"]
        if "role" in changes and changes["role"] != target["role"]:
            update["role"] = changes["role"]
            notes.append(f"role {changes['role']}")
        if "is_active" in changes and changes["is_active"] != target["is_active"]:
            update["is_active"] = changes["is_active"]
            notes.append("activated" if changes["is_active"] else "deactivated")
        if "password" in changes:
            update["password_hash"] = hash_password(changes["password"])
            notes.append("password reset")

        operation: dict = {"$set": update}
        # Role, status, password and employee-link changes end this user's existing sessions.
        revoke = bool({"role", "is_active", "password_hash", "employee_id"} & update.keys())
        if revoke:
            operation["$inc"] = {"token_version": 1}

        try:
            db.users.update_one({"_id": oid}, operation)
        except DuplicateKeyError:
            raise AppError(409, "EMAIL_TAKEN", "That email address or employee is already in use.")
        if revoke:
            revoke_user_sessions(db, oid)

    audit.record(
        db, admin, "user.update",
        f"Updated account '{target['username']}'" + (f": {', '.join(notes)}." if notes else "."),
        "user", oid,
    )
    return _out(db, db.users.find_one({"_id": oid}))
