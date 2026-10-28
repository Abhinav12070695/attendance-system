import { expect, test } from "@playwright/test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { ADMIN, WORKER } from "./global-setup";
import { signInAsAdmin, signInAsWorker, signInWithForm } from "./helpers";

const RUN = Date.now().toString(36).toUpperCase().slice(-5); // unique per run; the database is reused
const NO_FACE = { name: "no-face.png", mimeType: "image/png", buffer: readFileSync(new URL("./fixtures/no-face.png", import.meta.url)) };

test.describe("authentication and sessions", () => {
  test("validation, wrong password, reload keeps the session, sign-out ends it", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByText("Enter your username.")).toBeVisible();

    await signInWithForm(page, ADMIN.username, "definitely-wrong");
    await expect(page.getByRole("alert")).toHaveText("Invalid username or password.");
    await page.getByLabel("Password", { exact: true }).fill(ADMIN.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByText("Attendance, last 7 days")).toBeVisible();

    await page.goto("/employees");
    await page.reload();
    await expect(page.getByRole("heading", { name: "Employees" })).toBeVisible(); // restored from the refresh cookie
    const storage = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }));
    expect(storage).not.toMatch(/eyJ/); // no token in web storage

    await page.getByRole("button", { name: /Account menu/ }).click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
    // The refresh cookie is revoked on the server, not just forgotten by the browser.
    const status = await page.evaluate(async () => (await fetch("/api/auth/refresh", { method: "POST", headers: { "X-Requested-With": "fetch" } })).status);
    expect(status).toBe(401);
  });

  test("password visibility toggle", async ({ page }) => {
    await page.goto("/");
    const field = page.getByLabel("Password", { exact: true });
    await field.fill("secret-value");
    await page.getByRole("button", { name: "Show password" }).click();
    await expect(field).toHaveAttribute("type", "text");
  });
});

test.describe("employee self-service and permissions", () => {
  test("employee sees only their own pages; admin pages and APIs are refused", async ({ page }) => {
    await signInAsWorker(page);
    await page.goto("/");
    await expect(page.getByText("Recent attendance")).toBeVisible();
    await expect(page.getByRole("link", { name: "Employees" })).toHaveCount(0);
    await page.goto("/employees");
    await expect(page.getByText("Page not found")).toBeVisible();
    // The seeded employee has no registered face, so no punch is offered.
    await page.goto("/attendance/mark");
    await expect(page.getByText(/No face is registered|Attendance for today is complete/)).toBeVisible();
    const statuses = await page.evaluate(async () => {
      const refresh = await (await fetch("/api/auth/refresh", { method: "POST", headers: { "X-Requested-With": "fetch" } })).json();
      const headers = { Authorization: `Bearer ${refresh.access_token}`, "Content-Type": "application/json" };
      const users = await fetch("/api/users", { headers });
      const create = await fetch("/api/employees", { method: "POST", headers, body: JSON.stringify({ emp_code: "E2E-HACK", name: "Not Allowed" }) });
      const dashboard = await fetch("/api/dashboard/summary", { headers });
      const own = await fetch("/api/me/attendance/status", { headers });
      return [users.status, create.status, dashboard.status, own.status];
    });
    expect(statuses).toEqual([403, 403, 403, 200]);
  });

  test("history filters and profile", async ({ page }) => {
    await signInAsWorker(page);
    await page.goto("/attendance/history");
    await page.getByLabel("From", { exact: true }).fill("2030-01-02");
    await page.getByLabel("To", { exact: true }).fill("2030-01-01");
    await expect(page.getByText("Must be on or after the 'from' date.")).toBeVisible();
    await page.getByRole("button", { name: "Clear filters" }).click();
    await page.goto("/profile");
    await expect(page.getByText(WORKER.username).first()).toBeVisible();
    await page.getByRole("button", { name: "Change password" }).click();
    await expect(page.getByText("Enter your current password.")).toBeVisible();
  });
});

test.describe("employees", () => {
  test("register with the wizard (no face), duplicate check, search, edit, deactivate", async ({ page }) => {
    const code = `E2E-${RUN}`;
    await signInAsAdmin(page);
    await page.goto("/employees/new");
    await page.getByRole("button", { name: "Continue to photo" }).click();
    await expect(page.getByText("2–20 letters, digits, '-' or '_', e.g. FW-0042.")).toBeVisible();
    await page.getByLabel("Employee ID").fill(code.toLowerCase());
    await page.getByLabel("Full name").fill("Workflow Test Person");
    await page.getByLabel(/Aadhaar/).fill("1234");
    await page.getByRole("button", { name: "Continue to photo" }).click();
    await expect(page.getByText("12 digits; cannot start with 0 or 1.")).toBeVisible();
    await page.getByLabel(/Aadhaar/).fill("2345 6789 0123"); // synthetic test number
    await page.getByRole("button", { name: "Continue to photo" }).click();

    // Photo step: a picture without a face is rejected and nothing is enrolled.
    await page.locator('input[type="file"]').setInputFiles(NO_FACE);
    await page.getByRole("button", { name: "Check photo" }).click();
    await expect(page.getByRole("alert")).toContainText(/No face|not installed|could not/i, { timeout: 120_000 });
    await page.getByRole("button", { name: "Skip face for now" }).click();
    await page.getByRole("switch").click(); // no account
    await page.getByRole("button", { name: "Continue to review" }).click();
    await expect(page.getByText("XXXX XXXX 0123")).toBeVisible();
    await page.getByRole("button", { name: "Register employee" }).click();
    await expect(page.getByRole("heading", { name: "Workflow Test Person is registered" })).toBeVisible();

    // Duplicate ID is caught on the first step.
    await page.getByRole("button", { name: "Register another" }).click();
    await page.getByLabel("Employee ID").fill(code);
    await page.getByLabel("Full name").fill("Someone Else");
    await page.getByRole("button", { name: "Continue to photo" }).click();
    await expect(page.getByText(`Employee ID ${code} already exists.`)).toBeVisible();

    // Search, filters, sorting.
    await page.goto("/employees");
    await page.getByLabel("Search employees").fill(code);
    await expect(page.getByText("Workflow Test Person").filter({ visible: true }).first()).toBeVisible();
    await page.getByLabel("Filter by status").selectOption("inactive");
    await expect(page.getByText("No employees match")).toBeVisible();
    await page.getByLabel("Filter by status").selectOption("");
    await page.getByLabel("Filter by face registration").selectOption("missing");
    await expect(page.getByText("Workflow Test Person").filter({ visible: true }).first()).toBeVisible();

    // Edit and deactivate from the detail page.
    await page.getByText("Workflow Test Person").filter({ visible: true }).first().click();
    await page.getByRole("button", { name: "Edit" }).click();
    await page.getByRole("dialog").getByLabel("Full name").fill("Workflow Renamed Person");
    await page.getByRole("dialog").getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByRole("heading", { name: "Workflow Renamed Person" })).toBeVisible();
    await page.getByRole("button", { name: "Deactivate" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Deactivate" }).click();
    await expect(page.getByText("Workflow Renamed Person deactivated.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Reactivate" })).toBeVisible();
    await page.getByRole("button", { name: "Reactivate" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Reactivate" }).click();
    await expect(page.getByRole("button", { name: "Deactivate" })).toBeVisible();
  });
});

test.describe("user accounts", () => {
  test("create a linked employee account, edit role rules, deactivate and reactivate", async ({ page }) => {
    const username = `e2e-user-${RUN.toLowerCase()}`;
    await signInAsAdmin(page);
    await page.goto("/users");
    await page.getByRole("button", { name: "Add account" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Username").fill(username);
    await dialog.getByLabel("Full name").fill("Workflow User");
    await dialog.getByLabel("Password", { exact: true }).fill("short");
    await dialog.getByRole("button", { name: "Create account" }).click();
    await expect(dialog.getByText("Use at least 10 characters.")).toBeVisible();
    await dialog.getByLabel("Password", { exact: true }).fill("WorkflowPass#1");
    // Administrators cannot be linked to an employee.
    await dialog.getByLabel("Role").selectOption("admin");
    await expect(dialog.getByLabel("Employee record")).toBeDisabled();
    await dialog.getByLabel("Role").selectOption("user");
    await dialog.getByRole("button", { name: "Create account" }).click();
    await expect(page.getByText(`Account ${username} created.`)).toBeVisible();

    await page.getByLabel("Search accounts").fill(username);
    await expect(page.getByText("Not linked").filter({ visible: true }).first()).toBeVisible();
    await page.getByRole("button", { name: `Actions for ${username}` }).filter({ visible: true }).click();
    await page.getByRole("menuitem", { name: "Deactivate" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Deactivate" }).click();
    await expect(page.getByText(`${username} can no longer sign in.`)).toBeVisible();
    await page.getByRole("button", { name: `Actions for ${username}` }).filter({ visible: true }).click();
    await page.getByRole("menuitem", { name: "Reactivate" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Reactivate" }).click();
    await expect(page.getByText(`${username} can sign in again.`)).toBeVisible();
  });
});

test.describe("attendance, reports and settings", () => {
  test("records filters and CSV download", async ({ page }) => {
    await signInAsAdmin(page);
    await page.goto("/attendance");
    await page.getByLabel("Status").selectOption("incomplete");
    await expect(page.getByRole("button", { name: "Clear" })).toBeVisible();
    await page.getByRole("button", { name: "Clear" }).click();
    await page.getByLabel("From", { exact: true }).fill("2030-02-01");
    await page.getByLabel("To", { exact: true }).fill("2030-01-01");
    await expect(page.getByText("On or after 'from'.")).toBeVisible();
    await page.getByRole("button", { name: "Clear" }).click();
    const exportButton = page.getByRole("button", { name: "Export CSV" });
    if (await exportButton.isEnabled()) {
      const [download] = await Promise.all([page.waitForEvent("download"), exportButton.click()]);
      expect(download.suggestedFilename()).toMatch(/^attendance-\d{4}-\d{2}-\d{2}\.csv$/);
      const csv = readFileSync((await download.path())!, "utf8");
      expect(csv.split("\n")[0]).toMatch(/Punch In \([A-Za-z_]+\/[A-Za-z_]+\)/);
    }
  });

  test("monthly report and export", async ({ page }) => {
    await signInAsAdmin(page);
    await page.goto("/reports");
    await expect(page.getByText("E2E-001").filter({ visible: true }).first()).toBeVisible();
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Export CSV" }).click()]);
    expect(download.suggestedFilename()).toMatch(/^attendance-report-\d{4}-\d{2}-through-\d{4}-\d{2}-\d{2}\.csv$/);
  });

  test("attendance policy validation, save and audit log", async ({ page }) => {
    await signInAsAdmin(page);
    await page.goto("/settings");
    await page.getByLabel("Work starts").fill("18:00");
    await page.getByLabel("Work ends").fill("09:00");
    await page.getByRole("button", { name: "Save policy" }).click();
    await expect(page.getByText("Work end must be later than work start.")).toBeVisible();
    await page.getByLabel("Work starts").fill("");
    await page.getByLabel("Work ends").fill("");
    await page.getByLabel("Grace period (minutes)").fill(String(5 + (Date.now() % 20))); // always a change
    await page.getByRole("button", { name: "Save policy" }).click();
    await expect(page.getByText("Attendance policy saved.")).toBeVisible();
    await page.getByRole("tab", { name: "Audit log" }).click();
    await expect(page.getByText(/Attendance policy:/).first()).toBeVisible();
  });

  test("dashboard date picker and quick action", async ({ page }) => {
    await signInAsAdmin(page);
    await page.goto("/");
    await page.getByLabel("Date").fill("2026-01-05");
    await expect(page.getByRole("heading", { name: "05 Jan 2026" })).toBeVisible();
    await page.getByRole("button", { name: "Today" }).click();
    await expect(page.getByRole("heading", { name: "Today" })).toBeVisible();
    await page.getByRole("link", { name: "Open punch station" }).click();
    await expect(page).toHaveURL(/\/attendance\/station$/);
  });

  test("camera unavailable is explained and upload stays available", async ({ page, context }) => {
    await context.clearPermissions(); // no camera permission granted
    await signInAsAdmin(page);
    await page.goto("/employees");
    await page.getByLabel("Search employees").fill("E2E-002");
    await page.getByText("Rahul Verma").filter({ visible: true }).first().click();
    await page.getByRole("button", { name: /Register face/ }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Start camera" }).click();
    await expect(dialog.getByRole("alert")).toContainText(/Camera access was blocked|No camera was found|could not be started|in use/);
    await expect(dialog.getByRole("button", { name: "Upload photo" })).toBeEnabled();
    await expect(dialog.getByRole("button", { name: "Check photo" })).toBeDisabled();
  });

  test("group camera mode: switch, preview with no face, and back", async ({ page }) => {
    await signInAsAdmin(page);
    await page.goto("/attendance/station");
    await expect(page.getByRole("radio", { name: "One person" })).toHaveAttribute("aria-checked", "true");
    await page.getByRole("radio", { name: "Group" }).click();
    await expect(page).toHaveURL(/mode=group/);
    const identify = page.getByRole("button", { name: /Identify and punch in/ });
    await expect(identify).toBeDisabled();
    await page.locator('input[type="file"]').setInputFiles(NO_FACE);
    await expect(page.getByText(/No face was found in this photo/)).toBeVisible({ timeout: 60_000 });
    await expect(identify).toBeDisabled();
    await expect(page.locator("[data-testid=face-overlay] [data-face-index]")).toHaveCount(0);
    await page.getByRole("radio", { name: "Punch out" }).click();
    await expect(page.getByRole("button", { name: /Identify and punch out/ })).toBeVisible();
    await page.getByRole("radio", { name: "One person" }).click();
    await expect(page.getByLabel("Find employee")).toBeVisible();
    await expect(page).not.toHaveURL(/mode=group/);
  });
});

/**
 * Real faces, optional: set E2E_GROUP_DIR to a folder with enrol/<name>.jpg (one photo per
 * person, used to register them as E2E-G-<name>) and group.jpg (a photo with those people and,
 * ideally, someone who is NOT enrolled). No photos are shipped with the project.
 */
test.describe("group attendance with real faces", () => {
  const dir = process.env.E2E_GROUP_DIR;
  test.skip(!dir, "Set E2E_GROUP_DIR to run");

  test("everyone enrolled is identified and punched once; others are reported", async ({ page, playwright, baseURL }) => {
    test.setTimeout(240_000);
    const enrolDir = path.join(dir!, "enrol");
    const people = readdirSync(enrolDir).filter((f) => /\.(jpe?g|png)$/i.test(f));
    const api = await playwright.request.newContext({ baseURL, ignoreHTTPSErrors: true });
    const token = (await (await api.post("/api/auth/login", { data: ADMIN })).json()).access_token;
    const headers = { Authorization: `Bearer ${token}` };
    const names: string[] = [];
    for (const file of people) {
      const stem = path.parse(file).name.replace(/[^A-Za-z0-9]/g, "").slice(0, 10).toUpperCase();
      const code = `E2E-G-${stem}`;
      const name = `Group ${stem}`;
      names.push(name);
      let employee = (await (await api.get("/api/employees", { headers, params: { search: code } })).json()).items[0];
      if (!employee) {
        const created = await api.post("/api/employees", { headers, data: { emp_code: code, name } });
        expect(created.ok(), await created.text()).toBeTruthy();
        employee = await created.json();
      }
      if (!employee.has_face) {
        const face = await api.post(`/api/employees/${employee.id}/face`, {
          headers,
          multipart: { image: { name: file, mimeType: "image/jpeg", buffer: readFileSync(path.join(enrolDir, file)) } },
        });
        expect(face.ok(), await face.text()).toBeTruthy();
      }
    }

    await signInAsAdmin(page);
    await page.goto("/attendance/station?mode=group");
    const run = async () => {
      await page.locator('input[type="file"]').setInputFiles(path.join(dir!, "group.jpg"));
      await expect(page.getByText(/faces? found/)).toBeVisible({ timeout: 120_000 });
      const boxes = page.locator("[data-testid=face-overlay] [data-face-index]");
      expect(await boxes.count()).toBeGreaterThanOrEqual(people.length);
      await page.getByRole("button", { name: /Identify and punch in/ }).click();
      await expect(page.getByRole("status").filter({ hasText: /faces? in the photo/ })).toBeVisible({ timeout: 120_000 });
      const rows = page.getByRole("list", { name: "Result for each face" }).getByRole("listitem");
      expect(await rows.count()).toBe(await boxes.count());
      return rows;
    };

    const rows = await run();
    for (const name of names) {
      const row = rows.filter({ hasText: name });
      await expect(row).toHaveCount(1); // each enrolled person appears once
      await expect(row).toHaveAttribute("data-status", /verified_and_recorded|already_checked_in|already_completed/);
    }
    const unknown = rows.filter({ hasText: "Unknown person" });
    for (let i = 0; i < (await unknown.count()); i++) {
      await expect(unknown.nth(i)).toHaveAttribute("data-status", /unrecognized|ambiguous/);
    }

    // The same photo again: nobody is punched twice.
    await page.getByRole("button", { name: "New photo" }).click();
    const again = await run();
    await expect(again.and(page.locator("[data-status=verified_and_recorded]"))).toHaveCount(0);
    for (const name of names) {
      await expect(again.filter({ hasText: name })).toHaveAttribute("data-status", /already_checked_in|already_completed/);
    }
    await api.dispose();
  });
});
