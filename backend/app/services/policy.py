"""Attendance policy: working days, hours, holidays and how each day is classified.

The policy is stored in the `settings` collection (document "attendance_policy") and edited
by administrators on the Settings page. Until it is saved, DEFAULT_POLICY applies.

Definitions used everywhere (dashboard, reports, employee summaries):

  Expected employee (for a date)
      An employee whose record existed by the end of that date and who was active on it
      (still active, or deactivated after the date started).
  Present
      An expected employee with an attendance session dated that day (any status).
  Late
      Only when a work start time is configured: the session's punch-in, in local time,
      is later than work start + grace minutes, on a working day.
  Incomplete
      A session that was never punched out and is older than max_session_hours. It is closed
      automatically as "incomplete" (no duration) until an administrator corrects it.
  Absent
      An expected employee with no session on a working day that has ENDED: a past date,
      or today after the configured work end time. Before that, they are "not yet in", not
      absent. Weekends (non-working days) and holidays have no absences.
"""

from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta
from typing import Any

from pymongo.database import Database

from app.utils_time import local_today, to_local, utcnow

POLICY_ID = "attendance_policy"
WEEKDAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]

DEFAULT_POLICY: dict[str, Any] = {
    "work_start": None,  # "HH:MM" or None (no late tracking)
    "work_end": None,  # "HH:MM" or None (today counts as "in progress" until midnight)
    "grace_minutes": 10,
    "working_days": [0, 1, 2, 3, 4, 5],  # Monday-Saturday
    "holidays": [],  # [{"date": "YYYY-MM-DD", "name": "..."}]
    "max_session_hours": 16,
}


def _parse_hhmm(value: str | None) -> time | None:
    if not value:
        return None
    hours, minutes = value.split(":")
    return time(int(hours), int(minutes))


@dataclass
class Policy:
    work_start: time | None = None
    work_end: time | None = None
    grace_minutes: int = 10
    working_days: list[int] = field(default_factory=lambda: [0, 1, 2, 3, 4, 5])
    holidays: dict[str, str] = field(default_factory=dict)  # date -> name
    max_session_hours: int = 16
    updated_at: datetime | None = None

    @classmethod
    def from_doc(cls, doc: dict | None) -> "Policy":
        data = {**DEFAULT_POLICY, **(doc or {})}
        return cls(
            work_start=_parse_hhmm(data["work_start"]),
            work_end=_parse_hhmm(data["work_end"]),
            grace_minutes=int(data["grace_minutes"]),
            working_days=sorted(int(d) for d in data["working_days"]),
            holidays={h["date"]: h["name"] for h in data["holidays"]},
            max_session_hours=int(data["max_session_hours"]),
            updated_at=(doc or {}).get("updated_at"),
        )

    def to_public(self) -> dict[str, Any]:
        return {
            "work_start": self.work_start.strftime("%H:%M") if self.work_start else None,
            "work_end": self.work_end.strftime("%H:%M") if self.work_end else None,
            "grace_minutes": self.grace_minutes,
            "working_days": self.working_days,
            "holidays": [{"date": d, "name": n} for d, n in sorted(self.holidays.items())],
            "max_session_hours": self.max_session_hours,
            "updated_at": self.updated_at,
        }

    # ------------------------------------------------------------- day classification

    def holiday_name(self, day: date) -> str | None:
        return self.holidays.get(day.isoformat())

    def is_working_day(self, day: date) -> bool:
        return day.weekday() in self.working_days and self.holiday_name(day) is None

    def day_has_ended(self, day: date, now: datetime | None = None) -> bool:
        """Whether absences can be counted for `day` yet."""
        now = now or utcnow()
        today = local_today(now)
        if day < today:
            return True
        if day > today or self.work_end is None:
            return False
        return to_local(now).time() >= self.work_end

    def day_state(self, day: date, now: datetime | None = None) -> str:
        if self.holiday_name(day):
            return "holiday"
        if day.weekday() not in self.working_days:
            return "non_working"
        return "ended" if self.day_has_ended(day, now) else "in_progress"

    def late_minutes(self, punch_in_at: datetime) -> int | None:
        """Minutes late beyond the grace period, 0 if on time, None if lateness is not tracked."""
        if self.work_start is None:
            return None
        local = to_local(punch_in_at)
        if not self.is_working_day(local.date()):
            return None
        start = datetime.combine(local.date(), self.work_start, tzinfo=local.tzinfo)
        limit = start + timedelta(minutes=self.grace_minutes)
        if local <= limit:
            return 0
        return int((local - start).total_seconds() // 60)

    @property
    def max_session(self) -> timedelta:
        return timedelta(hours=self.max_session_hours)


def get_policy(db: Database) -> Policy:
    return Policy.from_doc(db.settings.find_one({"_id": POLICY_ID}))


def save_policy(db: Database, values: dict[str, Any]) -> Policy:
    now = utcnow()
    db.settings.update_one({"_id": POLICY_ID}, {"$set": {**values, "updated_at": now}}, upsert=True)
    return get_policy(db)


def close_stale_sessions(db: Database, policy: Policy, now: datetime | None = None) -> int:
    """Mark sessions left open longer than max_session_hours as incomplete (missing punch-out).

    Runs before attendance is read or written, so every screen sees the same state."""
    now = now or utcnow()
    result = db.attendance.update_many(
        {"status": "open", "punch_in_at": {"$lt": now - policy.max_session}},
        {"$set": {"status": "incomplete", "closed_as_incomplete_at": now, "updated_at": now}},
    )
    return result.modified_count
