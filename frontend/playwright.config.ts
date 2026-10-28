import { defineConfig } from "@playwright/test";

/**
 * Browser tests against a RUNNING app (backend + frontend). See README "Browser tests".
 *
 *   E2E_BASE_URL       where the app is served (default http://localhost:5173)
 *   E2E_ADMIN_USER     admin to use or create on a fresh database (default e2e-admin)
 *   E2E_ADMIN_PASSWORD (default E2eAdminPass#2026)
 *   PW_CHROMIUM_PATH   optional path to an existing Chromium instead of `npx playwright install chromium`
 *
 * Point the backend at a separate test database (MONGO_DB_NAME=attendance_e2e): the tests
 * create employees and users whose IDs start with E2E-. The suite signs in many times a
 * minute, so start that backend with LOGIN_ATTEMPTS_PER_MINUTE=1000 and
 * REFRESH_ATTEMPTS_PER_MINUTE=1000 (never in production).
 */
export default defineConfig({
  testDir: "./e2e",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]],
  globalSetup: "./e2e/global-setup.ts",
  use: {
    baseURL: process.env.E2E_BASE_URL || "http://localhost:5173",
    ignoreHTTPSErrors: true, // dev:lan uses a self-signed certificate
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    launchOptions: process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {},
  },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
});
