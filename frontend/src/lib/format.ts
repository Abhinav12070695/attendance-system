/**
 * Timestamps arrive from the API in UTC (ISO 8601) and are shown in the organisation's
 * timezone, which the backend reports through /api/meta (APP_TIMEZONE).
 */

let appTimezone = "Asia/Kolkata";
const cache = new Map<string, Intl.DateTimeFormat>();

export function setAppTimezone(tz: string): void {
  try {
    new Intl.DateTimeFormat("en-IN", { timeZone: tz });
    appTimezone = tz;
    cache.clear();
  } catch {
    /* unknown timezone: keep the default */
  }
}

export function getAppTimezone(): string {
  return appTimezone;
}

function fmt(key: string, options: Intl.DateTimeFormatOptions, locale = "en-IN"): Intl.DateTimeFormat {
  const cacheKey = `${locale}|${key}|${appTimezone}`;
  let f = cache.get(cacheKey);
  if (!f) {
    f = new Intl.DateTimeFormat(locale, { timeZone: appTimezone, ...options });
    cache.set(cacheKey, f);
  }
  return f;
}

export function formatTime(iso: string | null | undefined): string {
  return iso ? fmt("time", { hour: "2-digit", minute: "2-digit", hour12: true }).format(new Date(iso)) : "—";
}

export function formatDateTime(iso: string | null | undefined): string {
  return iso
    ? fmt("datetime", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: true }).format(new Date(iso))
    : "—";
}

/** Calendar date of a UTC timestamp, in the organisation's timezone. */
export function formatDate(iso: string | null | undefined): string {
  return iso ? fmt("date", { day: "2-digit", month: "short", year: "numeric" }).format(new Date(iso)) : "—";
}

/** Formats a calendar date string (YYYY-MM-DD) without timezone shifting. */
export function formatDay(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Intl.DateTimeFormat("en-IN", { timeZone: "UTC", day: "2-digit", month: "short", year: "numeric" }).format(
    new Date(Date.UTC(y, m - 1, d, 12)),
  );
}

export function formatWeekday(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Intl.DateTimeFormat("en-IN", { timeZone: "UTC", weekday: "short" }).format(new Date(Date.UTC(y, m - 1, d, 12)));
}

export function formatDuration(minutes: number | null | undefined): string {
  if (minutes === null || minutes === undefined) return "—";
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h ? `${h}h ${m.toString().padStart(2, "0")}m` : `${m}m`;
}

export function todayInAppZone(): string {
  return fmt("isodate", {}, "en-CA").format(new Date()); // en-CA gives YYYY-MM-DD
}

export function clockParts(now: Date): { time: string; seconds: string; period: string; date: string } {
  const parts = fmt("clock", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: true }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return {
    time: `${get("hour")}:${get("minute")}`,
    seconds: get("second"),
    period: get("dayPeriod").toUpperCase(),
    date: fmt("longdate", { weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(now),
  };
}

/** "Oct 2026" for a YYYY-MM month string. */
export function formatMonth(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return new Intl.DateTimeFormat("en-IN", { timeZone: "UTC", month: "long", year: "numeric" }).format(new Date(Date.UTC(y, m - 1, 15)));
}

export function formatHours(minutes: number | null | undefined): string {
  if (minutes === null || minutes === undefined) return "—";
  return `${(minutes / 60).toFixed(1)} h`;
}

export function currentMonthInAppZone(): string {
  return todayInAppZone().slice(0, 7);
}

/** Shifts a YYYY-MM-DD calendar date by whole days. */
export function addDays(day: string, delta: number): string {
  const [y, m, d] = day.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d + delta, 12));
  return date.toISOString().slice(0, 10);
}

/** Local date+time (YYYY-MM-DDTHH:MM) in the organisation's timezone, for datetime inputs. */
export function toZonedInputValue(iso: string): string {
  const parts = fmt("input", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }, "en-CA").formatToParts(new Date(iso));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}`;
}

/** Offset of the organisation's timezone at a given instant, e.g. "+05:30". */
export function zoneOffset(at: Date): string {
  const name = fmt("offset", { timeZoneName: "longOffset" }).formatToParts(at).find((p) => p.type === "timeZoneName")?.value ?? "GMT";
  const match = /GMT([+-]\d{2}):?(\d{2})?/.exec(name);
  return match ? `${match[1]}:${match[2] ?? "00"}` : "+00:00";
}

/** Converts a datetime-input value entered in the organisation's timezone to ISO 8601 with offset. */
export function zonedInputToIso(value: string): string {
  // Two passes handle a DST change between the guess and the real instant.
  let offset = zoneOffset(new Date(`${value}:00Z`));
  const guess = new Date(`${value}:00${offset}`);
  offset = zoneOffset(guess);
  return `${value}:00${offset}`;
}

export function greeting(now: Date): string {
  const hour = Number(fmt("hour", { hour: "2-digit", hourCycle: "h23" }).format(now));
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  return "Good evening";
}

/** Calendar date (YYYY-MM-DD) of a UTC timestamp in the organisation's timezone. */
export function dayOfInstant(iso: string): string {
  return fmt("isodate", {}, "en-CA").format(new Date(iso));
}

/** Time only for today's events, date and time for older ones. */
export function formatWhen(iso: string): string {
  return dayOfInstant(iso) === todayInAppZone() ? formatTime(iso) : formatDateTime(iso);
}
