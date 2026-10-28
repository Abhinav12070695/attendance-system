/**
 * API client.
 *
 * Sessions: the short-lived access token lives only in memory (never in localStorage or
 * sessionStorage). The refresh token is an HttpOnly cookie the page cannot read; the
 * browser sends it to /api/auth/refresh, which returns a new access token. A page reload
 * restores the session the same way.
 *
 * Requests go to the same-origin /api path by default (Vite proxies it to FastAPI in
 * development; the backend serves the app in production).
 */

import type { TokenResponse } from "./types";

/**
 * Base URL of the API. Default "/api" = same origin. For a separately hosted API, build with
 * VITE_API_BASE_URL=https://api.example.com/api and add the site's origin to CORS_ORIGINS.
 */
export const API_BASE = (import.meta.env.VITE_API_BASE_URL || "/api").replace(/\/+$/, "");
const CSRF_HEADERS = { "X-Requested-With": "fetch" };

let accessToken: string | null = null;
let accessExpiresAt = 0;
let refreshing: Promise<TokenResponse> | null = null;
let sessionEndedHandler: ((reason: string) => void) | null = null;
let tokenListener: ((response: TokenResponse) => void) | null = null;

export class ApiError extends Error {
  status: number;
  code: string;
  fieldErrors: Record<string, string>;
  data: Record<string, unknown>;

  constructor(status: number, message: string, code = "ERROR", data: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.data = data;
    this.fieldErrors = {};
    const errors = data.errors;
    if (Array.isArray(errors)) {
      for (const e of errors as { field?: string; message?: string }[]) {
        if (e.field && e.message && !this.fieldErrors[e.field]) this.fieldErrors[e.field] = e.message;
      }
    }
  }
}

export function getToken(): string | null {
  return accessToken;
}

export function setSession(response: TokenResponse | null): void {
  accessToken = response?.access_token ?? null;
  accessExpiresAt = response ? Date.now() + response.expires_in * 1000 : 0;
}

/** Milliseconds until the access token expires (0 when there is none). */
export function accessTokenRemaining(): number {
  return accessToken ? Math.max(accessExpiresAt - Date.now(), 0) : 0;
}

/** Called when the server ends the session (expired, revoked, deactivated). */
export function onSessionEnded(handler: ((reason: string) => void) | null): void {
  sessionEndedHandler = handler;
}

/** Called whenever a refresh produces a new token (keeps the signed-in user up to date). */
export function onTokenRefreshed(listener: ((response: TokenResponse) => void) | null): void {
  tokenListener = listener;
}

type Query = Record<string, string | number | boolean | null | undefined>;

export function buildQuery(params: Query = {}): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : "";
}

async function toApiError(response: Response): Promise<ApiError> {
  let data: Record<string, unknown> = {};
  let isJson = false;
  try {
    data = await response.json();
    isJson = true;
  } catch {
    /* non-JSON error body */
  }
  // The backend always answers with JSON. A non-JSON 5xx comes from the dev proxy or a
  // gateway, which means the backend itself could not be reached.
  const message =
    typeof data.detail === "string"
      ? data.detail
      : !isJson && response.status >= 500
        ? "Cannot reach the backend server. Check that it is running on port 8000 and try again."
        : `Request failed (${response.status}).`;
  const code = typeof data.code === "string" ? data.code : "ERROR";
  return new ApiError(response.status, message, code, data);
}

async function send(path: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(`${API_BASE}${path}`, init);
  } catch {
    throw new ApiError(0, "Cannot reach the server. Check your connection and that the backend is running.", "NETWORK");
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

/**
 * Exchange the refresh cookie for a new access token. Concurrent callers share one request.
 * If another tab rotated the cookie a moment earlier, the server answers REFRESH_RACE and the
 * request is retried once (the browser then holds the newer cookie).
 */
export function refreshSession(): Promise<TokenResponse> {
  if (!refreshing) {
    refreshing = (async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        const response = await send("/auth/refresh", { method: "POST", credentials: "include", headers: CSRF_HEADERS });
        if (response.ok) {
          const body = (await response.json()) as TokenResponse;
          setSession(body);
          tokenListener?.(body);
          return body;
        }
        const error = await toApiError(response);
        if (error.code === "REFRESH_RACE" && attempt === 0) {
          await sleep(400);
          continue;
        }
        throw error;
      }
      throw new ApiError(401, "Your session has ended. Please sign in again.", "SESSION_EXPIRED");
    })().finally(() => {
      refreshing = null;
    });
  }
  return refreshing;
}

const RENEWABLE = new Set(["SESSION_EXPIRED", "INVALID_TOKEN", "SESSION_REVOKED", "NOT_AUTHENTICATED"]);

async function raw(path: string, init: RequestInit = {}, retried = false): Promise<Response> {
  const headers = new Headers(init.headers);
  if (accessToken) headers.set("Authorization", `Bearer ${accessToken}`);
  const isAuthCall = path.startsWith("/auth/");
  const response = await send(path, { ...init, headers, credentials: isAuthCall ? "include" : "same-origin" });
  if (response.ok) return response;

  const error = await toApiError(response);
  // An expired access token is renewed once, transparently, then the request is repeated.
  if (response.status === 401 && !isAuthCall && !retried && accessToken && RENEWABLE.has(error.code)) {
    try {
      await refreshSession();
    } catch (refreshError) {
      setSession(null);
      sessionEndedHandler?.("Your session has ended. Please sign in again.");
      throw refreshError instanceof ApiError ? refreshError : error;
    }
    return raw(path, init, true);
  }
  if (response.status === 401 && !isAuthCall && accessToken) {
    setSession(null);
    sessionEndedHandler?.("Your session has ended. Please sign in again.");
  }
  throw error;
}

export async function apiGet<T>(path: string, params?: Query): Promise<T> {
  const response = await raw(path + buildQuery(params));
  return response.json() as Promise<T>;
}

export async function apiSend<T>(method: "POST" | "PATCH" | "PUT", path: string, body?: unknown): Promise<T> {
  const response = await raw(path, {
    method,
    headers: { "Content-Type": "application/json", ...(path.startsWith("/auth/") ? CSRF_HEADERS : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return response.json() as Promise<T>;
}

export async function apiDelete<T>(path: string): Promise<T> {
  const response = await raw(path, { method: "DELETE" });
  return response.json() as Promise<T>;
}

export async function apiUpload<T>(
  path: string,
  fields: Record<string, string>,
  file: Blob,
  headers?: Record<string, string>,
): Promise<T> {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  form.append("image", file, "capture.jpg");
  const response = await raw(path, { method: "POST", body: form, headers });
  return response.json() as Promise<T>;
}

/**
 * A new random request ID for the Idempotency-Key header. One ID per photo and action: a retry
 * of the same request (after a timeout or network error) reuses it, so the server returns the
 * first result instead of punching twice. crypto.randomUUID needs a secure context, so plain
 * http:// on a LAN falls back to getRandomValues.
 */
export function newRequestKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export const idempotencyHeader = (key: string) => ({ "Idempotency-Key": key });

export async function apiBlob(path: string, params?: Query): Promise<Blob> {
  const response = await raw(path + buildQuery(params));
  return response.blob();
}

/** Filename from a Content-Disposition header, if present. */
export async function apiDownload(path: string, params?: Query): Promise<{ blob: Blob; filename: string | null }> {
  const response = await raw(path + buildQuery(params));
  const disposition = response.headers.get("Content-Disposition") || "";
  const match = /filename="([^"]+)"/.exec(disposition);
  return { blob: await response.blob(), filename: match ? match[1] : null };
}

export async function logoutRequest(): Promise<void> {
  try {
    await send("/auth/logout", { method: "POST", credentials: "include", headers: CSRF_HEADERS });
  } finally {
    setSession(null);
  }
}
