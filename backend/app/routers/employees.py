import logging
import os
import re
import uuid
from pathlib import Path

from bson import ObjectId
from fastapi import APIRouter, Depends, File, Query, Response, UploadFile
from pymongo import ASCENDING, DESCENDING
from pymongo.database import Database
from pymongo.errors import DuplicateKeyError

from app.config import get_settings
from app.deps import get_current_user, get_database, require_admin
from app.errors import AppError
from app.schemas import EmployeeCreate, EmployeeList, EmployeePublic, EmployeeUpdate, FaceCheckResult
from app.security import hash_aadhaar
from app.serializers import accounts_for, employee_out, parse_object_id
from app.services import audit
from app.services.face import FaceEngine, build_template, get_face_engine
from app.services.images import decode_image, encode_jpeg, quality_warnings, read_upload, to_array
from app.utils_time import utcnow

SORT_FIELDS = {"emp_code": "emp_code", "name": "name", "created_at": "created_at", "status": "status"}

router = APIRouter(prefix="/employees", tags=["employees"])
logger = logging.getLogger(__name__)


def _photo_path(oid: ObjectId) -> Path:
    # File name comes from the ObjectId only, never from user input (prevents path traversal).
    directory = get_settings().upload_dir / "employees"
    return directory / f"{oid}.jpg"


def _store_photo(oid: ObjectId, jpeg_bytes: bytes) -> None:
    path = _photo_path(oid)
    path.parent.mkdir(parents=True, exist_ok=True)
    # Unique temp name per upload, so concurrent uploads cannot interleave writes.
    tmp = path.with_name(f"{oid}.{uuid.uuid4().hex}.tmp")
    try:
        tmp.write_bytes(jpeg_bytes)
        os.replace(tmp, path)  # atomic replace on the same filesystem
    finally:
        tmp.unlink(missing_ok=True)


def _load_employee(db: Database, oid: ObjectId) -> dict:
    doc = db.employees.find_one({"_id": oid})
    if doc is None:
        raise AppError(404, "EMPLOYEE_NOT_FOUND", "Employee not found.")
    return doc


def _out(db: Database, doc: dict) -> dict:
    return employee_out(doc, db.users.find_one({"employee_id": doc["_id"]}, {"username": 1, "is_active": 1}))


@router.get("", response_model=EmployeeList)
def list_employees(
    search: str = Query(default="", max_length=64),
    status: str | None = Query(default=None, pattern="^(active|inactive)$"),
    face: str | None = Query(default=None, pattern="^(registered|missing)$"),
    sort: str = Query(default="emp_code", pattern="^(emp_code|name|created_at|status)$"),
    order: str = Query(default="asc", pattern="^(asc|desc)$"),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    _admin: dict = Depends(require_admin),
    db: Database = Depends(get_database),
) -> dict:
    query: dict = {}
    if search.strip():
        pattern = re.escape(search.strip())
        query["$or"] = [
            {"emp_code": {"$regex": pattern, "$options": "i"}},
            {"name": {"$regex": pattern, "$options": "i"}},
        ]
    if status:
        query["status"] = status
    if face == "registered":
        query["has_face"] = True
    elif face == "missing":
        query["has_face"] = {"$ne": True}

    total = db.employees.count_documents(query)
    direction = ASCENDING if order == "asc" else DESCENDING
    sort_spec = [(SORT_FIELDS[sort], direction)]
    if sort != "emp_code":
        sort_spec.append(("emp_code", ASCENDING))  # stable order for equal values
    docs = list(db.employees.find(query).sort(sort_spec).skip((page - 1) * page_size).limit(page_size))
    accounts = accounts_for(db, [d["_id"] for d in docs])
    return {
        "items": [employee_out(d, accounts.get(d["_id"])) for d in docs],
        "total": total,
        "page": page,
        "page_size": page_size,
    }


@router.post("", response_model=EmployeePublic, status_code=201)
def create_employee(
    body: EmployeeCreate,
    admin: dict = Depends(require_admin),
    db: Database = Depends(get_database),
) -> dict:
    now = utcnow()
    doc = {
        "emp_code": body.emp_code,
        "name": body.name,
        "status": body.status,
        "aadhaar_hash": None,
        "aadhaar_last4": None,
        "has_photo": False,
        "has_face": False,
        "face_registered_at": None,
        "created_at": now,
        "updated_at": now,
        "deactivated_at": now if body.status == "inactive" else None,
    }
    if body.aadhaar:
        doc["aadhaar_hash"] = hash_aadhaar(body.aadhaar)
        doc["aadhaar_last4"] = body.aadhaar[-4:]
    try:
        result = db.employees.insert_one(doc)
    except DuplicateKeyError:
        raise AppError(409, "EMP_CODE_EXISTS", f"Employee ID {body.emp_code} already exists.", errors=[
            {"field": "emp_code", "message": f"Employee ID {body.emp_code} already exists."}
        ])
    audit.record(db, admin, "employee.create", f"Registered employee {body.emp_code} ({body.name}).", "employee", result.inserted_id)
    return _out(db, db.employees.find_one({"_id": result.inserted_id}))


@router.get("/{employee_id}", response_model=EmployeePublic)
def get_employee(
    employee_id: str,
    _admin: dict = Depends(require_admin),
    db: Database = Depends(get_database),
) -> dict:
    return _out(db, _load_employee(db, parse_object_id(employee_id)))


@router.patch("/{employee_id}", response_model=EmployeePublic)
def update_employee(
    employee_id: str,
    body: EmployeeUpdate,
    admin: dict = Depends(require_admin),
    db: Database = Depends(get_database),
) -> dict:
    """Edit ordinary details. Face data is never touched here."""
    oid = parse_object_id(employee_id)
    current = _load_employee(db, oid)
    changes = body.model_dump(exclude_unset=True)

    now = utcnow()
    update: dict = {"updated_at": now}
    notes: list[str] = []
    if changes.get("name") is not None and changes["name"] != current["name"]:
        update["name"] = changes["name"]
        notes.append("name")
    if changes.get("status") is not None and changes["status"] != current["status"]:
        update["status"] = changes["status"]
        # Recorded so that absence counts for past dates stay correct after deactivation.
        update["deactivated_at"] = now if changes["status"] == "inactive" else None
        notes.append("deactivated" if changes["status"] == "inactive" else "reactivated")
    if "aadhaar" in changes:
        if changes["aadhaar"]:
            update["aadhaar_hash"] = hash_aadhaar(changes["aadhaar"])
            update["aadhaar_last4"] = changes["aadhaar"][-4:]
        else:
            update["aadhaar_hash"] = None
            update["aadhaar_last4"] = None
        notes.append("Aadhaar")

    db.employees.update_one({"_id": oid}, {"$set": update})
    # Denormalised name on attendance rows follows the employee, so reports stay consistent.
    if "name" in update:
        db.attendance.update_many({"employee_id": oid}, {"$set": {"employee_name": update["name"]}})
    if notes:
        action = "employee.deactivate" if "deactivated" in notes else "employee.update"
        audit.record(db, admin, action, f"Updated employee {current['emp_code']}: {', '.join(notes)}.", "employee", oid)
    return _out(db, _load_employee(db, oid))


@router.post("/{employee_id}/photo", response_model=EmployeePublic)
def upload_photo(
    employee_id: str,
    image: UploadFile = File(...),
    _admin: dict = Depends(require_admin),
    db: Database = Depends(get_database),
) -> dict:
    oid = parse_object_id(employee_id)
    _load_employee(db, oid)
    data = read_upload(image)
    jpeg = encode_jpeg(decode_image(data))
    _store_photo(oid, jpeg)
    db.employees.update_one(
        {"_id": oid}, {"$set": {"has_photo": True, "updated_at": utcnow()}}
    )
    return _out(db, _load_employee(db, oid))


@router.get("/{employee_id}/photo")
def get_photo(
    employee_id: str,
    user: dict = Depends(get_current_user),
    db: Database = Depends(get_database),
) -> Response:
    """Reference photo: administrators, or the employee whose photo it is."""
    oid = parse_object_id(employee_id)
    if user["role"] != "admin" and user.get("employee_id") != oid:
        raise AppError(403, "FORBIDDEN", "You can only view your own photo.")
    _load_employee(db, oid)
    path = _photo_path(oid)
    if not path.is_file():
        raise AppError(404, "PHOTO_NOT_FOUND", "This employee has no photo yet.")
    return Response(
        content=path.read_bytes(),
        media_type="image/jpeg",
        headers={"Cache-Control": "private, no-store"},
    )


@router.post("/{employee_id}/face", response_model=EmployeePublic)
def register_face(
    employee_id: str,
    image: UploadFile = File(...),
    admin: dict = Depends(require_admin),
    db: Database = Depends(get_database),
    engine: FaceEngine = Depends(get_face_engine),
) -> dict:
    """Detect the face in the photo, store its embedding, and keep the photo as the reference image.
    Nothing is saved unless exactly one face is detected."""
    oid = parse_object_id(employee_id)
    employee = _load_employee(db, oid)

    image_obj = decode_image(read_upload(image))
    embedding = engine.represent(to_array(image_obj))

    template = {"employee_id": oid, **build_template(engine, embedding)}
    try:
        db.face_templates.replace_one({"employee_id": oid}, template, upsert=True)
    except DuplicateKeyError:
        # Two registrations raced to insert; the other one created the document, so replace it.
        db.face_templates.replace_one({"employee_id": oid}, template)
    _store_photo(oid, encode_jpeg(image_obj))
    now = utcnow()
    db.employees.update_one(
        {"_id": oid},
        {"$set": {"has_face": True, "has_photo": True, "face_registered_at": now, "updated_at": now}},
    )
    verb = "Re-registered" if employee.get("has_face") else "Registered"
    audit.record(db, admin, "face.enroll", f"{verb} face for employee {employee['emp_code']}.", "employee", oid)
    return _out(db, _load_employee(db, oid))


@router.delete("/{employee_id}/face", response_model=EmployeePublic)
def remove_biometric_data(
    employee_id: str,
    admin: dict = Depends(require_admin),
    db: Database = Depends(get_database),
) -> dict:
    """Erase the employee's face template and photo (data-retention / erasure requests).

    The employee record and attendance history are kept; the employee cannot punch in
    until a face is registered again."""
    oid = parse_object_id(employee_id)
    employee = _load_employee(db, oid)
    db.face_templates.delete_one({"employee_id": oid})
    _photo_path(oid).unlink(missing_ok=True)
    db.employees.update_one(
        {"_id": oid},
        {"$set": {"has_face": False, "has_photo": False, "face_registered_at": None, "updated_at": utcnow()}},
    )
    # Audit trail without personal data: who removed biometric data for which record.
    logger.info("Biometric data removed for employee %s by user %s.", oid, admin["_id"])
    audit.record(db, admin, "face.erase", f"Removed face data and photo of employee {employee['emp_code']}.", "employee", oid)
    return _out(db, _load_employee(db, oid))


@router.post("/face-check", response_model=FaceCheckResult)
def check_face_photo(
    image: UploadFile = File(...),
    _admin: dict = Depends(require_admin),
    engine: FaceEngine = Depends(get_face_engine),
) -> dict:
    """Validate a photo before enrolment: readable image, exactly one face, quality hints.
    Nothing is stored and no biometric data is returned."""
    image_obj = decode_image(read_upload(image))
    engine.represent(to_array(image_obj))  # raises NO_FACE / MULTIPLE_FACES
    warnings = quality_warnings(image_obj)
    width, height = image_obj.size
    return {
        "ok": True,
        "message": "One face detected. The photo can be used for enrolment.",
        "warnings": warnings,
        "width": width,
        "height": height,
    }
