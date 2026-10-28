import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthProvider, useAuth } from "../auth/AuthContext";
import { apiGet, getToken, setSession } from "../lib/api";
import type { TokenResponse } from "../lib/types";

const USER = {
  id: "u1",
  username: "ravi",
  full_name: "Ravi Kumar",
  email: null,
  role: "user" as const,
  is_active: true,
  employee: { id: "e1", emp_code: "FW-1", name: "Ravi Kumar", status: "active" as const },
  created_at: "2026-01-01T00:00:00Z",
  last_login_at: null,
};

function tokenResponse(token: string): TokenResponse {
  return { access_token: token, token_type: "bearer", expires_in: 900, user: USER };
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function Status() {
  const { state } = useAuth();
  return <p data-testid="status">{state.status}</p>;
}

function renderAuth() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <AuthProvider>
          <Status />
        </AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  setSession(null);
});

describe("session restore on page load (refresh cookie)", () => {
  it("signs in from the refresh cookie and keeps the token only in memory", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(json(tokenResponse("fresh-token")));
    renderAuth();
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("signed-in"));
    expect(getToken()).toBe("fresh-token");
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe("/api/auth/refresh");
    expect((init as RequestInit).credentials).toBe("include");
    expect(new Headers((init as RequestInit).headers).get("X-Requested-With")).toBe("fetch");
    expect(sessionStorage.length + localStorage.length).toBe(0);
  });

  it("shows the sign-in page when there is no valid session", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(json({ detail: "Please sign in.", code: "NOT_AUTHENTICATED" }, 401));
    renderAuth();
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("signed-out"));
    expect(getToken()).toBeNull();
  });

  it("reports an unreachable server instead of signing out", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("Failed to fetch"));
    renderAuth();
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("unreachable"));
  });

  it("retries once when another tab rotated the cookie at the same moment", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(json({ detail: "Session renewed in another tab.", code: "REFRESH_RACE" }, 401))
      .mockResolvedValueOnce(json(tokenResponse("second-try")));
    renderAuth();
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("signed-in"), { timeout: 3000 });
    expect(getToken()).toBe("second-try");
  });
});

describe("expired access token during use", () => {
  it("renews the token once and repeats the request", async () => {
    setSession(tokenResponse("old-token"));
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(json({ detail: "Expired", code: "SESSION_EXPIRED" }, 401))
      .mockResolvedValueOnce(json(tokenResponse("new-token")))
      .mockResolvedValueOnce(json({ ok: true }));
    await expect(apiGet<{ ok: boolean }>("/employees")).resolves.toEqual({ ok: true });
    expect(String(fetchMock.mock.calls[1][0])).toBe("/api/auth/refresh");
    expect(new Headers((fetchMock.mock.calls[2][1] as RequestInit).headers).get("Authorization")).toBe("Bearer new-token");
  });

  it("does not loop when renewal fails", async () => {
    setSession(tokenResponse("old-token"));
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(json({ detail: "Expired", code: "SESSION_EXPIRED" }, 401))
      .mockResolvedValueOnce(json({ detail: "Session ended", code: "SESSION_REVOKED" }, 401));
    await expect(apiGet("/employees")).rejects.toMatchObject({ status: 401 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(getToken()).toBeNull();
  });

  it("does not try to renew on a permission error", async () => {
    setSession(tokenResponse("token"));
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(json({ detail: "Administrator access is required.", code: "FORBIDDEN" }, 403));
    await expect(apiGet("/users")).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(getToken()).toBe("token");
  });
});
