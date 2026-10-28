import logging
import threading

from pymongo import ASCENDING, DESCENDING, MongoClient
from pymongo.database import Database

from app.config import get_settings

logger = logging.getLogger(__name__)

_client: MongoClient | None = None


def get_client() -> MongoClient:
    """Return a process-wide MongoClient (PyMongo pools connections internally)."""
    global _client
    if _client is None:
        settings = get_settings()
        _client = MongoClient(
            settings.mongo_uri,
            serverSelectionTimeoutMS=settings.mongo_server_timeout_ms,
            tz_aware=True,  # datetimes come back timezone-aware (UTC)
        )
    return _client


def get_db() -> Database:
    return get_client()[get_settings().mongo_db_name]


def close_client() -> None:
    global _client, _indexes_ready
    if _client is not None:
        _client.close()
        _client = None
    _indexes_ready = False


_indexes_ready = False
_index_lock = threading.Lock()


def ensure_indexes() -> None:
    """Create indexes once per process, on the first successful database access.

    Startup may happen while MongoDB is down; without this, the app would keep running
    without its unique indexes after MongoDB came back, and the duplicate-attendance
    protection would silently disappear. Raises PyMongoError while MongoDB is unreachable."""
    global _indexes_ready
    if _indexes_ready:
        return
    with _index_lock:
        if not _indexes_ready:
            init_indexes(get_db())
            _indexes_ready = True


def init_indexes(db: Database) -> None:
    """Create collections' indexes. Safe to run repeatedly (create_index is idempotent)."""
    # Users: unique login name; email unique only when present.
    db.users.create_index([("username", ASCENDING)], unique=True, name="uniq_username")
    db.users.create_index(
        [("email", ASCENDING)],
        unique=True,
        partialFilterExpression={"email": {"$type": "string"}},
        name="uniq_email",
    )

    # At most one sign-in account per employee (only linked accounts carry employee_id).
    db.users.create_index(
        [("employee_id", ASCENDING)],
        unique=True,
        partialFilterExpression={"employee_id": {"$type": "objectId"}},
        name="uniq_user_employee",
    )

    # Sign-in sessions (refresh tokens). Only a SHA-256 hash of each token is stored.
    db.sessions.create_index([("token_hash", ASCENDING)], unique=True, name="uniq_session_token")
    db.sessions.create_index([("user_id", ASCENDING)], name="idx_session_user")
    db.sessions.create_index([("family_id", ASCENDING)], name="idx_session_family")
    # MongoDB deletes expired sessions automatically.
    db.sessions.create_index([("expires_at", ASCENDING)], expireAfterSeconds=0, name="ttl_session_expiry")

    # Employees: unique employee code, lookups by name and status.
    db.employees.create_index([("emp_code", ASCENDING)], unique=True, name="uniq_emp_code")
    db.employees.create_index([("name", ASCENDING)], name="idx_employee_name")
    db.employees.create_index([("status", ASCENDING)], name="idx_employee_status")

    # Face templates: exactly one active template per employee.
    db.face_templates.create_index(
        [("employee_id", ASCENDING)], unique=True, name="uniq_face_employee"
    )

    # Attendance: history lookups, date filters, and at most ONE open session per employee.
    db.attendance.create_index(
        [("employee_id", ASCENDING), ("punch_in_at", DESCENDING)],
        name="idx_att_employee_time",
    )
    db.attendance.create_index([("punch_date", ASCENDING)], name="idx_att_date")
    db.attendance.create_index(
        [("status", ASCENDING), ("punch_in_at", DESCENDING)], name="idx_att_status_time"
    )
    db.attendance.create_index(
        [("employee_id", ASCENDING)],
        unique=True,
        partialFilterExpression={"status": "open"},
        name="uniq_open_session_per_employee",
    )
    # At most one session per employee per calendar day. day_key = "<employee id>:<date>".
    # Records created before this rule existed have no day_key and are not affected.
    db.attendance.create_index(
        [("day_key", ASCENDING)],
        unique=True,
        partialFilterExpression={"day_key": {"$type": "string"}},
        name="uniq_session_per_employee_day",
    )

    # Idempotent punch requests; MongoDB removes them after the retention period.
    db.idempotency_keys.create_index([("expires_at", ASCENDING)], expireAfterSeconds=0, name="ttl_idempotency")

    # Audit log: newest first.
    db.audit_logs.create_index([("at", DESCENDING)], name="idx_audit_time")
