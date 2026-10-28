import { describe, expect, it } from "vitest";
import { accessTokenRemaining, setSession } from "../lib/api";
import { addDays, setAppTimezone, toZonedInputValue, zonedInputToIso } from "../lib/format";
import { scaledSize } from "../lib/image";
import { aadhaarField, empCodeField, passwordStrength, usernameField } from "../lib/validation";

describe("scaledSize", () => {
  it("leaves small images alone", () => {
    expect(scaledSize(800, 600)).toEqual({ width: 800, height: 600 });
  });
  it("shrinks the longest side to the limit, keeping the aspect ratio", () => {
    expect(scaledSize(4032, 3024)).toEqual({ width: 1280, height: 960 });
    expect(scaledSize(3024, 4032)).toEqual({ width: 960, height: 1280 });
  });
});

describe("in-memory session", () => {
  it("tracks the remaining access-token lifetime", () => {
    setSession({ access_token: "t", token_type: "bearer", expires_in: 900, user: {} as never });
    expect(accessTokenRemaining()).toBeGreaterThan(890_000);
    setSession(null);
    expect(accessTokenRemaining()).toBe(0);
  });
});

describe("validation mirrors the backend", () => {
  it("normalises and checks usernames", () => {
    expect(usernameField.parse("  Ravi.K ")).toBe("ravi.k");
    expect(usernameField.safeParse("ab").success).toBe(false);
    expect(usernameField.safeParse("has space").success).toBe(false);
  });
  it("upper-cases employee IDs", () => {
    expect(empCodeField.parse(" fw-0042 ")).toBe("FW-0042");
    expect(empCodeField.safeParse("-bad").success).toBe(false);
  });
  it("accepts an empty or valid Aadhaar only", () => {
    expect(aadhaarField.parse("")).toBe("");
    expect(aadhaarField.parse("2345 6789 0123")).toBe("234567890123");
    expect(aadhaarField.safeParse("1234 5678 9012").success).toBe(false); // starts with 1
    expect(aadhaarField.safeParse("23456789").success).toBe(false);
  });
  it("rates password strength", () => {
    expect(passwordStrength("short").score).toBe(1);
    expect(passwordStrength("longerpassword1").score).toBe(2);
    expect(passwordStrength("Longer-Password#2026").score).toBe(3);
  });
});

describe("timezone-aware date inputs", () => {
  it("round-trips a correction time in the organisation's timezone", () => {
    setAppTimezone("Asia/Kolkata");
    expect(zonedInputToIso("2026-10-17T18:30")).toBe("2026-10-17T18:30:00+05:30");
    expect(toZonedInputValue("2026-10-17T13:00:00Z")).toBe("2026-10-17T18:30");
  });
  it("applies daylight saving for zones that use it", () => {
    setAppTimezone("Europe/London");
    expect(zonedInputToIso("2026-07-01T09:00")).toBe("2026-07-01T09:00:00+01:00");
    expect(zonedInputToIso("2026-12-01T09:00")).toBe("2026-12-01T09:00:00+00:00");
    setAppTimezone("Asia/Kolkata");
  });
  it("shifts calendar dates", () => {
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });
});
