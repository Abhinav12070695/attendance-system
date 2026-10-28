import { expect, test, type Page } from "@playwright/test";
import { expectInViewport, layoutProblems, overlappingControls, signInAsAdmin, signInAsWorker } from "./helpers";

interface Device {
  name: string;
  width: number;
  height: number;
  touch: boolean;
}

const DEVICES: Device[] = [
  { name: "small-phone", width: 320, height: 568, touch: true },
  { name: "standard-phone", width: 375, height: 667, touch: true },
  { name: "large-phone", width: 430, height: 932, touch: true },
  { name: "tablet", width: 768, height: 1024, touch: true },
  { name: "laptop", width: 1366, height: 768, touch: false },
  { name: "desktop", width: 1920, height: 1080, touch: false },
  // Landscape
  { name: "small-phone-landscape", width: 568, height: 320, touch: true },
  { name: "standard-phone-landscape", width: 667, height: 375, touch: true },
  { name: "large-phone-landscape", width: 932, height: 430, touch: true },
  { name: "tablet-landscape", width: 1024, height: 768, touch: true },
];

type Target = { name: string; path: string; ready: (page: Page) => Promise<void> };

const ADMIN_PAGES: Target[] = [
  { name: "dashboard", path: "/", ready: (p) => expect(p.getByText("Attendance, last 7 days")).toBeVisible() },
  { name: "employees", path: "/employees", ready: (p) => expect(p.getByText("E2E-001").filter({ visible: true }).first()).toBeVisible() },
  { name: "register-employee", path: "/employees/new", ready: (p) => expect(p.getByRole("button", { name: "Continue to photo" })).toBeVisible() },
  { name: "records", path: "/attendance", ready: (p) => expect(p.getByRole("button", { name: "Export CSV" })).toBeVisible() },
  { name: "punch-station", path: "/attendance/station", ready: (p) => expect(p.getByLabel("Find employee")).toBeVisible() },
  {
    name: "punch-station-group",
    path: "/attendance/station?mode=group",
    ready: (p) => expect(p.getByRole("button", { name: /Identify and punch in/ })).toBeVisible(),
  },
  { name: "reports", path: "/reports", ready: (p) => expect(p.getByLabel("Month", { exact: true })).toBeVisible() },
  { name: "users", path: "/users", ready: (p) => expect(p.getByText("e2e-worker").filter({ visible: true }).first()).toBeVisible() },
  { name: "settings", path: "/settings", ready: (p) => expect(p.getByRole("button", { name: "Save policy" })).toBeVisible() },
  { name: "profile", path: "/profile", ready: (p) => expect(p.getByRole("button", { name: "Change password" })).toBeVisible() },
];

const EMPLOYEE_PAGES: Target[] = [
  { name: "my-dashboard", path: "/", ready: (p) => expect(p.getByText("Recent attendance")).toBeVisible() },
  { name: "mark-attendance", path: "/attendance/mark", ready: (p) => expect(p.getByRole("heading", { name: "Mark attendance" })).toBeVisible() },
  { name: "my-history", path: "/attendance/history", ready: (p) => expect(p.getByRole("heading", { name: "My attendance history" })).toBeVisible() },
  { name: "my-profile", path: "/profile", ready: (p) => expect(p.getByRole("button", { name: "Change password" })).toBeVisible() },
];

async function smallestText(page: Page): Promise<number> {
  return page.evaluate(() => {
    let min = Infinity;
    for (const el of Array.from(document.querySelectorAll<HTMLElement>("body *"))) {
      if (!Array.from(el.childNodes).some((n) => n.nodeType === Node.TEXT_NODE && n.textContent!.trim())) continue;
      const s = getComputedStyle(el);
      const b = el.getBoundingClientRect();
      if (s.visibility === "hidden" || s.display === "none" || b.width === 0 || el.closest(".sr-only, svg, .recharts-wrapper")) continue;
      min = Math.min(min, parseFloat(s.fontSize));
    }
    return min;
  });
}

async function checkLayout(page: Page, label: string) {
  expect(await layoutProblems(page), `${label}: layout`).toEqual([]);
  expect(await overlappingControls(page), `${label}: overlapping controls`).toEqual([]);
  expect(await smallestText(page), `${label}: smallest text size`).toBeGreaterThanOrEqual(11);
}

for (const device of DEVICES) {
  test.describe(`${device.name} ${device.width}x${device.height}`, () => {
    test.use({ viewport: { width: device.width, height: device.height }, hasTouch: device.touch, isMobile: device.touch });

    test("sign-in page fits", async ({ page }) => {
      await page.goto("/");
      await page.getByRole("button", { name: "Sign in" }).click(); // shows validation messages
      await expect(page.getByText("Enter your username.")).toBeVisible();
      await checkLayout(page, "sign-in");
      // Reachable without zooming: on short landscape phones the page may scroll vertically.
      await page.locator("form button[type=submit]").scrollIntoViewIfNeeded();
      await expectInViewport(page, "form button[type=submit]");
      await page.screenshot({ path: `test-results/responsive/${device.name}-signin.png`, fullPage: true });
    });

    for (const target of ADMIN_PAGES) {
      test(`admin ${target.name} has no layout problems`, async ({ page }) => {
        await signInAsAdmin(page);
        await page.goto(target.path);
        await target.ready(page);
        await page.waitForLoadState("networkidle");
        await checkLayout(page, target.name);
        // Navigation is always reachable: sidebar on wide screens, menu button otherwise.
        if (device.width >= 1024) await expect(page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Employees" })).toBeVisible();
        else await expect(page.getByRole("button", { name: "Open menu" })).toBeVisible();
        await page.screenshot({ path: `test-results/responsive/${device.name}-${target.name}.png`, fullPage: true });
      });
    }

    for (const target of EMPLOYEE_PAGES) {
      test(`employee ${target.name} has no layout problems`, async ({ page }) => {
        await signInAsWorker(page);
        await page.goto(target.path);
        await target.ready(page);
        await page.waitForLoadState("networkidle");
        await checkLayout(page, target.name);
        // Bottom navigation below the desktop breakpoint, sidebar above it.
        const nav = page.getByRole("navigation", { name: "Main" }).filter({ visible: true });
        await expect(nav.getByRole("link", { name: /history/i })).toBeVisible();
        if (device.width < 1024) await expectInViewport(page, "nav[aria-label=Main]:visible");
        await page.screenshot({ path: `test-results/responsive/${device.name}-${target.name}.png`, fullPage: true });
      });
    }

    test("employee detail page and dialogs fit", async ({ page }) => {
      await signInAsAdmin(page);
      await page.goto("/employees");
      await page.getByText("E2E-001").filter({ visible: true }).first().click();
      await expect(page.getByRole("heading", { name: /Anjali/ })).toBeVisible();
      await page.waitForLoadState("networkidle");
      await checkLayout(page, "employee detail");
      await page.screenshot({ path: `test-results/responsive/${device.name}-employee-detail.png`, fullPage: true });

      for (const action of ["Edit", /Register face|Re-register face/]) {
        await page.getByRole("button", { name: action }).first().click();
        const dialog = page.getByRole("dialog");
        await expect(dialog).toBeVisible();
        await expectInViewport(page, "[role=dialog]");
        // The dialog's own buttons stay reachable even on a short landscape screen.
        await expect(dialog.getByRole("button", { name: "Cancel" })).toBeInViewport();
        await page.screenshot({ path: `test-results/responsive/${device.name}-dialog-${typeof action === "string" ? "edit" : "face"}.png` });
        await dialog.getByRole("button", { name: "Cancel" }).click();
        await expect(dialog).toBeHidden();
      }
    });

    test("punch station picker and controls are usable", async ({ page }) => {
      await signInAsAdmin(page);
      await page.goto("/attendance/station");
      await page.getByLabel("Find employee").fill("E2E-00");
      await expect(page.getByRole("option").first()).toBeVisible();
      await expectInViewport(page, "#employee-options");
      await page.getByRole("option").first().click();
      // Seeded employees have no face, so the station explains why no punch is possible.
      await expect(page.getByText(/No face is registered|Attendance for today is complete|Punch in/).first()).toBeVisible();
      const action = page.getByRole("link", { name: "Register face" }).or(page.getByRole("button", { name: /Choose another|Verify and punch/ })).first();
      await action.scrollIntoViewIfNeeded();
      await expect(action).toBeInViewport();
      if (device.touch) {
        const box = await action.boundingBox();
        expect(box!.height, "touch target height").toBeGreaterThanOrEqual(40);
      }
      await checkLayout(page, "punch station with employee");
    });

    if (device.width < 1024) {
      test("admin menu opens, navigates and closes", async ({ page }) => {
        await signInAsAdmin(page);
        await page.goto("/");
        await page.getByRole("button", { name: "Open menu" }).click();
        const drawer = page.getByRole("dialog", { name: "Navigation menu" });
        await expect(drawer).toBeVisible();
        await page.waitForTimeout(400); // let the slide-in animation finish before measuring
        // The drawer fits the screen; on short landscape phones its link list scrolls inside it.
        await expectInViewport(page, "[role=dialog][aria-label='Navigation menu'] aside");
        await drawer.getByRole("link", { name: "Settings" }).scrollIntoViewIfNeeded();
        await expect(drawer.getByRole("link", { name: "Settings" })).toBeInViewport();
        await page.screenshot({ path: `test-results/responsive/${device.name}-menu.png` });
        await drawer.getByRole("link", { name: "User accounts" }).click();
        await expect(page).toHaveURL(/\/users$/);
        await expect(drawer).toBeHidden();
        await page.getByRole("button", { name: "Open menu" }).click();
        await expect(drawer).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(drawer).toBeHidden();
      });
    }
  });
}
