from datetime import date, datetime, time, timezone
from zoneinfo import ZoneInfo

from app.config import get_settings


def utcnow() -> datetime:
    """Current UTC time at millisecond precision, the precision MongoDB stores, so a value
    returned straight after a write equals the value read back later."""
    now = datetime.now(timezone.utc)
    return now.replace(microsecond=now.microsecond // 1000 * 1000)


def aware(value: datetime) -> datetime:
    """Treat naive datetimes (some drivers/tests return them) as UTC."""
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value


def local_timezone() -> ZoneInfo:
    return ZoneInfo(get_settings().app_timezone)


def to_local(value: datetime) -> datetime:
    return aware(value).astimezone(local_timezone())


def local_today(now: datetime | None = None) -> date:
    """The calendar date in the configured business timezone (e.g. Asia/Kolkata)."""
    now = now or utcnow()
    return now.astimezone(local_timezone()).date()


def local_date_str(now: datetime | None = None) -> str:
    return local_today(now).isoformat()


def local_day_bounds(day: date) -> tuple[datetime, datetime]:
    """UTC instants of the start of `day` and the start of the next day, in the business timezone."""
    from datetime import timedelta

    tz = local_timezone()
    start = datetime.combine(day, time.min, tzinfo=tz)
    end = datetime.combine(day + timedelta(days=1), time.min, tzinfo=tz)
    return start.astimezone(timezone.utc), end.astimezone(timezone.utc)
