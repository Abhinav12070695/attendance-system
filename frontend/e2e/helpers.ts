import { expect, type Page } from "@playwright/test";
import { ADMIN, WORKER } from "./global-setup";

/**
 * Signs in through the API before the page loads. The page's request context shares the
 * browser's cookie jar, so the HttpOnly refresh cookie is set and the app restores the
 * session from it, exactly as after a real sign-in. (Tokens are never stored in web storage.)
 */
export async function signIn(page: Page, who: { username: string; password: string } = ADMIN) {
  const response = await page.request.post("/api/auth/login", { data: who });
  expect(response.ok(), `sign in as ${who.username}`).toBeTruthy();
}

export const signInAsAdmin = (page: Page) => signIn(page, ADMIN);
export const signInAsWorker = (page: Page) => signIn(page, WORKER);

export async function signInWithForm(page: Page, username: string, password: string) {
  await page.goto("/");
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

/** Layout problems that make a page unusable at the current viewport. */
export async function layoutProblems(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const problems: string[] = [];
    const vw = document.documentElement.clientWidth;
    if (document.documentElement.scrollWidth > vw + 1) {
      problems.push(`page scrolls horizontally (${document.documentElement.scrollWidth}px content in ${vw}px)`);
    }
    // Interactive elements must be fully on screen horizontally (unless inside a scroll container).
    const controls = Array.from(document.querySelectorAll<HTMLElement>("button, a[href], input, select, textarea, [role=tab]"));
    for (const el of controls) {
      const style = getComputedStyle(el);
      if (style.visibility === "hidden" || style.display === "none" || el.closest("[aria-hidden=true], .sr-only")) continue;
      const box = el.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue;
      let scroller: HTMLElement | null = el.parentElement;
      let insideScroller = false;
      while (scroller && scroller !== document.body) {
        const overflowX = getComputedStyle(scroller).overflowX;
        if ((overflowX === "auto" || overflowX === "scroll") && scroller.scrollWidth > scroller.clientWidth) {
          insideScroller = true;
          break;
        }
        scroller = scroller.parentElement;
      }
      if (!insideScroller && (box.left < -1 || box.right > vw + 1)) {
        const label = (el.getAttribute("aria-label") || el.textContent || el.tagName).trim().slice(0, 40);
        problems.push(`"${label}" is cut off (x ${Math.round(box.left)}–${Math.round(box.right)} of ${vw})`);
      }
    }
    return problems;
  });
}

/** Overlapping visible buttons/links/inputs in the main content (a sign of a broken layout). */
export async function overlappingControls(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const els = Array.from(document.querySelectorAll<HTMLElement>("main button, main a[href], main input, main select")).filter((el) => {
      const s = getComputedStyle(el);
      const b = el.getBoundingClientRect();
      // Adornments (show-password, clear-search) sit inside their field on purpose.
      return s.visibility !== "hidden" && s.display !== "none" && b.width > 0 && b.height > 0 && !el.closest(".sr-only, [aria-hidden=true], [data-adornment]");
    });
    const out: string[] = [];
    for (let i = 0; i < els.length; i++) {
      for (let j = i + 1; j < els.length; j++) {
        if (els[i].contains(els[j]) || els[j].contains(els[i])) continue;
        const a = els[i].getBoundingClientRect();
        const b = els[j].getBoundingClientRect();
        const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (overlapX > 4 && overlapY > 4) {
          const name = (el: HTMLElement) => (el.getAttribute("aria-label") || el.textContent || el.tagName).trim().slice(0, 30);
          out.push(`"${name(els[i])}" overlaps "${name(els[j])}"`);
        }
      }
    }
    return out;
  });
}

export async function expectInViewport(page: Page, selector: string) {
  const box = await page.locator(selector).first().boundingBox();
  const vp = page.viewportSize()!;
  expect(box, `${selector} should be visible`).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(-1);
  expect(box!.y).toBeGreaterThanOrEqual(-1);
  expect(box!.x + box!.width).toBeLessThanOrEqual(vp.width + 1);
  expect(box!.y + box!.height).toBeLessThanOrEqual(vp.height + 1);
}
