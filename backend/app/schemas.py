import re
from datetime import date, datetime
from typing import Literal, Optional

from pydantic import BaseModel, Field, field_validator, model_validator

USERNAME_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{2,31}$")
EMP_CODE_RE = re.compile(r"^[A-Z0-9][A-Z0-9_-]{1,19}$")
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
# Aadhaar: 12 digits, first digit 2-9 (UIDAI rule). Spaces/hyphens are stripped first.
AADHAAR_RE = re.compile(r"^[2-9]\d{11}$")
HHMM_RE = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")

Role = Literal["admin", "user"]
EmployeeStatus = Literal["active", "inactive"]
SessionStatus = Literal["open", "completed", "incomplete"]


def check_password(value: str) -> str:
    if len(value) < 10:
        raise ValueError("Password must be at least 10 characters.")
    if len(value.encode("utf-8")) > 72:
        raise ValueError("Password must be 72 bytes or fewer.")
    return value


def normalize_username(value: str) -> str:
    value = value.strip().lower()
    if not USERNAME_RE.match(value):
        raise ValueError(
            "Username must be 3-32 characters: lowercase letters, digits, '.', '_' or '-'."
        )
    return value


def normalize_email(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    value = value.strip().lower()
    if value == "":
        return None
    if len(value) > 254 or not EMAIL_RE.match(value):
        raise ValueError("Enter a valid email address.")
    return value


def normalize_name(value: str) -> str:
    value = " ".join(value.split())
    if len(value) < 2 or len(value) > 120:
        raise ValueError("Name must be between 2 and 120 characters.")
    return value


def normalize_aadhaar(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    digits = re.sub(r"[\s-]", "", value)
    if digits == "":
        return None
    if not AADHAAR_RE.match(digits):
        raise ValueError("Aadhaar number must be 12 digits and cannot start with 0 or 1.")
    return digits


class _Page(BaseModel):
    total: int
    page: int
    page_size: int


# ---------------------------------------------------------------- auth / users

class EmployeeRef(BaseModel):
    id: str
    emp_code: str
    name: str
    status: EmployeeStatus


class UserPublic(BaseModel):
    id: str
    username: str
    full_name: str
    email: Optional[str] = None
    role: Role
    is_active: bool
    employee: Optional[EmployeeRef] = None
    created_at: datetime
    last_login_at: Optional[datetime] = None


class SetupRequest(BaseModel):
    username: str
    full_name: str
    password: str

    @field_validator("username")
    @classmethod
    def _username(cls, v: str) -> str:
        return normalize_username(v)

    @field_validator("full_name")
    @classmethod
    def _full_name(cls, v: str) -> str:
        return normalize_name(v)

    @field_validator("password")
    @classmethod
    def _password(cls, v: str) -> str:
        return check_password(v)


class LoginRequest(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=72)


class ChangePasswordRequest(BaseModel):
    current_password: str = Field(min_length=1, max_length=72)
    new_password: str

    @field_validator("new_password")
    @classmethod
    def _password(cls, v: str) -> str:
        return check_password(v)


class TokenResponse(BaseModel):
    access_token: str
    token_type: Literal["bearer"] = "bearer"
    expires_in: int
    user: UserPublic


class UserCreate(BaseModel):
    username: str
    full_name: str
    email: Optional[str] = None
    password: str
    role: Role = "user"
    employee_id: Optional[str] = None

    @field_validator("username")
    @classmethod
    def _username(cls, v: str) -> str:
        return normalize_username(v)

    @field_validator("full_name")
    @classmethod
    def _full_name(cls, v: str) -> str:
        return normalize_name(v)

    @field_validator("email")
    @classmethod
    def _email(cls, v: Optional[str]) -> Optional[str]:
        return normalize_email(v)

    @field_validator("password")
    @classmethod
    def _password(cls, v: str) -> str:
        return check_password(v)

    @field_validator("employee_id")
    @classmethod
    def _employee(cls, v: Optional[str]) -> Optional[str]:
        return v or None

    @model_validator(mode="after")
    def _admin_not_linked(self) -> "UserCreate":
        if self.role == "admin" and self.employee_id:
            raise ValueError("Administrator accounts cannot be linked to an employee.")
        return self


class UserUpdate(BaseModel):
    full_name: Optional[str] = None
    email: Optional[str] = None  # empty string clears the email
    role: Optional[Role] = None
    is_active: Optional[bool] = None
    password: Optional[str] = None
    employee_id: Optional[str] = None  # empty string unlinks

    @field_validator("full_name")
    @classmethod
    def _full_name(cls, v: Optional[str]) -> Optional[str]:
        return normalize_name(v) if v is not None else None

    @field_validator("email")
    @classmethod
    def _email(cls, v: Optional[str]) -> Optional[str]:
        return normalize_email(v)

    @field_validator("password")
    @classmethod
    def _password(cls, v: Optional[str]) -> Optional[str]:
        return check_password(v) if v is not None else None


class UserList(_Page):
    items: list[UserPublic]


# ---------------------------------------------------------------- employees

class EmployeeCreate(BaseModel):
    emp_code: str
    name: str
    aadhaar: Optional[str] = None
    status: EmployeeStatus = "active"

    @field_validator("emp_code")
    @classmethod
    def _emp_code(cls, v: str) -> str:
        v = v.strip().upper()
        if not EMP_CODE_RE.match(v):
            raise ValueError("Employee ID must be 2-20 letters, digits, '-' or '_'.")
        return v

    @field_validator("name")
    @classmethod
    def _name(cls, v: str) -> str:
        return normalize_name(v)

    @field_validator("aadhaar")
    @classmethod
    def _aadhaar(cls, v: Optional[str]) -> Optional[str]:
        return normalize_aadhaar(v)


class EmployeeUpdate(BaseModel):
    name: Optional[str] = None
    aadhaar: Optional[str] = None  # empty string clears it
    status: Optional[EmployeeStatus] = None

    @field_validator("name")
    @classmethod
    def _name(cls, v: Optional[str]) -> Optional[str]:
        return normalize_name(v) if v is not None else None

    @field_validator("aadhaar")
    @classmethod
    def _aadhaar(cls, v: Optional[str]) -> Optional[str]:
        return normalize_aadhaar(v)


class AccountRef(BaseModel):
    id: str
    username: str
    is_active: bool


class EmployeePublic(BaseModel):
    id: str
    emp_code: str
    name: str
    status: EmployeeStatus
    aadhaar_masked: Optional[str] = None
    has_photo: bool
    has_face: bool
    face_registered_at: Optional[datetime] = None
    account: Optional[AccountRef] = None
    created_at: datetime
    updated_at: datetime
    deactivated_at: Optional[datetime] = None


class EmployeeList(_Page):
    items: list[EmployeePublic]


class FaceCheckResult(BaseModel):
    ok: bool
    message: str
    warnings: list[str]
    width: int
    height: int


# ---------------------------------------------------------------- attendance

class VerificationInfo(BaseModel):
    model: str
    metric: str
    distance: float
    threshold: float
    verified: bool
    liveness_checked: bool = False
    at: datetime


class CorrectionInfo(BaseModel):
    by_name: str
    at: datetime
    note: str
    previous_status: SessionStatus


class AttendancePublic(BaseModel):
    id: str
    employee_id: str
    emp_code: str
    employee_name: str
    punch_date: str
    status: SessionStatus
    punch_in_at: datetime
    punch_out_at: Optional[datetime] = None
    duration_minutes: Optional[int] = None
    late_minutes: Optional[int] = None  # None: lateness not tracked; 0: on time
    punch_in_verification: Optional[VerificationInfo] = None
    punch_out_verification: Optional[VerificationInfo] = None
    correction: Optional[CorrectionInfo] = None


class AttendanceList(_Page):
    items: list[AttendancePublic]


class PunchResult(BaseModel):
    action: Literal["punch_in", "punch_out"]
    attendance: AttendancePublic
    message: str


# ---------------------------------------------------------------- camera capture (one or many faces)

FaceIssue = Literal["low_confidence", "too_small", "at_edge", "invalid"]
CaptureFaceStatus = Literal[
    "verified_and_recorded",
    "already_checked_in",
    "already_completed",
    "not_checked_in",
    "unrecognized",
    "ambiguous",
    "poor_face_quality",
    "inactive_employee",
    "verification_failed",
    "processing_failed",
]


class FaceBox(BaseModel):
    """Pixel box in the processed photo (image_width x image_height, not mirrored)."""

    x: int
    y: int
    width: int
    height: int


class DetectedFaceOut(BaseModel):
    face_index: int
    bounding_box: FaceBox
    usable: bool
    issue: Optional[FaceIssue] = None
    message: str


class DetectResult(BaseModel):
    request_id: str
    image_width: int
    image_height: int
    faces_detected: int
    usable_faces: int
    max_faces: int
    faces: list[DetectedFaceOut]


class CaptureFaceResult(BaseModel):
    face_index: int  # frame-local label (Face 1, Face 2, ... left to right); not an identity
    bounding_box: FaceBox
    status: CaptureFaceStatus
    employee_id: Optional[str] = None
    emp_code: Optional[str] = None
    employee_name: Optional[str] = None
    attendance_action: Literal["punch_in", "punch_out"]
    attendance_status: Optional[SessionStatus] = None
    attendance_id: Optional[str] = None
    recorded_at: Optional[datetime] = None
    message: str


class CaptureSummary(BaseModel):
    recorded: int
    already_done: int  # already punched in, or the day is already complete
    not_checked_in: int  # punch-out requested but no open punch-in
    unrecognized: int
    ambiguous: int
    poor_quality: int
    inactive: int
    failed: int


class CaptureResult(BaseModel):
    request_id: str
    mode: Literal["single", "multi"]
    action: Literal["punch_in", "punch_out"]
    # completed: every face recorded; partial: some recorded; none_recorded: nothing recorded
    status: Literal["completed", "partial", "none_recorded"]
    image_width: int
    image_height: int
    faces_detected: int
    faces_processed: int
    results: list[CaptureFaceResult]
    summary: CaptureSummary
    warnings: list[str]


DayState = Literal["not_started", "on_shift", "completed", "incomplete"]


class AttendanceDayStatus(BaseModel):
    employee: EmployeePublic
    date: str
    state: DayState
    next_action: Optional[Literal["punch_in", "punch_out"]] = None
    message: str
    open_session: Optional[AttendancePublic] = None
    today_session: Optional[AttendancePublic] = None
    working_day: bool
    holiday_name: Optional[str] = None
    work_start: Optional[str] = None
    work_end: Optional[str] = None


class CorrectionRequest(BaseModel):
    punch_out_at: datetime
    note: str = Field(min_length=3, max_length=300)

    @field_validator("punch_out_at")
    @classmethod
    def _aware(cls, v: datetime) -> datetime:
        if v.tzinfo is None:
            raise ValueError("Include the timezone offset in the punch-out time.")
        return v

    @field_validator("note")
    @classmethod
    def _note(cls, v: str) -> str:
        v = " ".join(v.split())
        if len(v) < 3:
            raise ValueError("Add a short note explaining the correction.")
        return v


class MonthSummary(BaseModel):
    month: str
    working_days: int
    present_days: int
    absent_days: int
    incomplete_days: int
    late_days: Optional[int] = None
    total_minutes: int
    average_minutes: Optional[int] = None


# ---------------------------------------------------------------- policy / settings

class Holiday(BaseModel):
    date: date
    name: str = Field(min_length=1, max_length=80)

    @field_validator("name")
    @classmethod
    def _name(cls, v: str) -> str:
        return " ".join(v.split())


class AttendancePolicy(BaseModel):
    work_start: Optional[str] = None
    work_end: Optional[str] = None
    grace_minutes: int = Field(default=10, ge=0, le=180)
    working_days: list[int] = Field(default_factory=lambda: [0, 1, 2, 3, 4, 5])
    holidays: list[Holiday] = Field(default_factory=list, max_length=366)
    max_session_hours: int = Field(default=16, ge=4, le=24)

    @field_validator("work_start", "work_end")
    @classmethod
    def _hhmm(cls, v: Optional[str]) -> Optional[str]:
        if v in (None, ""):
            return None
        if not HHMM_RE.match(v):
            raise ValueError("Use a 24-hour time such as 09:30.")
        return v

    @field_validator("working_days")
    @classmethod
    def _days(cls, v: list[int]) -> list[int]:
        days = sorted(set(v))
        if not days or any(d < 0 or d > 6 for d in days):
            raise ValueError("Choose at least one working day.")
        return days

    @field_validator("holidays")
    @classmethod
    def _unique_holidays(cls, v: list[Holiday]) -> list[Holiday]:
        seen = set()
        for h in v:
            if h.date in seen:
                raise ValueError(f"{h.date.isoformat()} is listed twice.")
            seen.add(h.date)
        return sorted(v, key=lambda h: h.date)

    @model_validator(mode="after")
    def _order(self) -> "AttendancePolicy":
        if self.work_start and self.work_end and self.work_end <= self.work_start:
            raise ValueError("Work end must be later than work start.")
        return self


class AttendancePolicyOut(AttendancePolicy):
    updated_at: Optional[datetime] = None


class AuditEntry(BaseModel):
    id: str
    at: datetime
    actor_name: str
    action: str
    summary: str
    target_type: Optional[str] = None
    target_id: Optional[str] = None


class AuditList(_Page):
    items: list[AuditEntry]


# ---------------------------------------------------------------- dashboard

class TrendDay(BaseModel):
    date: str
    expected: int
    present: int
    late: Optional[int] = None
    rate: Optional[float] = None
    working_day: bool


class ActivityItem(BaseModel):
    attendance_id: str
    employee_id: str
    emp_code: str
    employee_name: str
    event: Literal["punch_in", "punch_out", "incomplete", "corrected"]
    at: datetime


class DashboardSummary(BaseModel):
    timezone: str
    today: str
    date: str
    day_state: Literal["in_progress", "ended", "non_working", "holiday"]
    holiday_name: Optional[str] = None
    total_employees: int
    active_employees: int
    inactive_employees: int
    active_with_face: int
    expected: int
    present: int
    checked_in_now: Optional[int] = None  # only for today
    completed: int
    incomplete: int
    not_yet_in: Optional[int] = None  # day in progress
    absent: Optional[int] = None  # day ended, working day
    late: Optional[int] = None  # work start configured, working day
    attendance_rate: Optional[float] = None
    late_tracking: bool
    trend: list[TrendDay]
    recent_activity: list[ActivityItem]


# ---------------------------------------------------------------- reports

class MonthlyReportRow(BaseModel):
    employee_id: str
    emp_code: str
    name: str
    status: EmployeeStatus
    working_days: int
    present_days: int
    absent_days: int
    incomplete_days: int
    late_days: Optional[int] = None
    total_minutes: int
    average_minutes: Optional[int] = None
    attendance_rate: Optional[float] = None


class MonthlyReport(_Page):
    month: str
    through: str
    late_tracking: bool
    items: list[MonthlyReportRow]
    totals: MonthlyReportRow
