import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, apiGet, buildQuery, setSession } from "../lib/api";
import { formatDate, formatDay, formatDuration, formatTime, setAppTimezone } from "../lib/format";

afterEach(() => {
  vi.restoreAllMocks();
  setSession(null);
});

describe("buildQuery", () => {
  it("drops empty values and encodes the rest", () => {
    expect(buildQuery({ search: "a b", page: 2, status: "", from: undefined, x: null })).toBe("?search=a+b&page=2");
    expect(buildQuery({})).toBe("");
  });
});

describe("api client", () => {
  it("sends the bearer token and parses JSON", async () => {
    setSession({ access_token: "tok-123", token_type: "bearer", expires_in: 900, user: {} as never });
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    await expect(apiGet("/thing", { q: "x" })).resolves.toEqual({ ok: true });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/thing?q=x");
    expect(new Headers(init!.headers).get("Authorization")).toBe("Bearer tok-123");
  });

  it("turns error responses into ApiError with field errors", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({ detail: "Name too short", code: "VALIDATION_ERROR", errors: [{ field: "name", message: "Name too short" }] }),
        { status: 422 },
      ),
    );
    const error = (await apiGet("/x").catch((e: unknown) => e)) as ApiError;
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(422);
    expect(error.code).toBe("VALIDATION_ERROR");
    expect(error.fieldErrors).toEqual({ name: "Name too short" });
  });

  it("reports network failures clearly", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("Failed to fetch"));
    const error = (await apiGet("/x").catch((e: unknown) => e)) as ApiError;
    expect(error.code).toBe("NETWORK");
    expect(error.message).toMatch(/Cannot reach the server/);
  });
});

describe("formatting", () => {
  it("shows UTC timestamps in the configured timezone", () => {
    setAppTimezone("Asia/Kolkata");
    // 03:30 UTC is 09:00 in India (UTC+5:30)
    expect(formatTime("2026-10-17T03:30:00Z").toLowerCase()).toContain("09:00");
    setAppTimezone("UTC");
    expect(formatTime("2026-10-17T03:30:00Z").toLowerCase()).toContain("03:30");
    setAppTimezone("Asia/Kolkata");
  });

  it("formats calendar dates without shifting the day", () => {
    expect(formatDay("2026-01-01")).toMatch(/01 Jan 2026/);
  });

  it("formats durations", () => {
    expect(formatDuration(null)).toBe("—");
    expect(formatDuration(45)).toBe("45m");
    expect(formatDuration(125)).toBe("2h 05m");
  });

  it("ignores an invalid timezone", () => {
    setAppTimezone("Not/AZone");
    expect(formatTime("2026-10-17T03:30:00Z").toLowerCase()).toContain("09:00");
  });
});

describe("audit regressions", () => {
  it("explains a non-JSON 5xx from the proxy as an unreachable backend", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("", { status: 500, headers: { "Content-Type": "text/plain" } }));
    const error = (await apiGet("/x").catch((e: unknown) => e)) as ApiError;
    expect(error.message).toMatch(/Cannot reach the backend server/);
  });

  it("keeps the backend's own JSON 500 message", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ detail: "An unexpected error occurred.", code: "INTERNAL_ERROR" }), { status: 500 }),
    );
    const error = (await apiGet("/x").catch((e: unknown) => e)) as ApiError;
    expect(error.message).toBe("An unexpected error occurred.");
  });

  it("shows a timestamp's local calendar date, not its UTC date", () => {
    setAppTimezone("Asia/Kolkata");
    // 20:00 UTC on 17 Oct is 01:30 on 18 Oct in India.
    expect(formatDate("2026-10-17T20:00:00Z")).toMatch(/18 Oct 2026/);
  });
});
