import { test, expect, type Page } from "@playwright/test";
import { signInAsTestMember } from "./helpers/auth";

// Read-only layout checks at phone, tablet and desktop widths. Run scoped:
//   npx playwright test tests/e2e/layout-responsive.spec.ts

const VIEWPORTS = [
  { name: "phone", width: 375, height: 800 },
  { name: "tablet", width: 768, height: 1024 },
  { name: "laptop", width: 1280, height: 800 },
  { name: "desktop", width: 1440, height: 900 },
];

const PUBLIC_PAGES = ["/", "/about", "/join", "/books", "/blog", "/events", "/providers", "/contact"];
const MEMBER_PAGES = ["/account/home", "/account", "/account/billing", "/account/my-plan", "/account/progress", "/account/profile"];

async function overflowReport(page: Page) {
  return page.evaluate(() => {
    const vw = window.innerWidth;
    const wide = Array.from(document.body.querySelectorAll("*"))
      .filter((el) => {
        const r = el.getBoundingClientRect();
        // Ignore anything inside a deliberate sideways scroller.
        return r.right > vw + 1 && r.width > 0 && !el.closest("[class*='overflow-x-auto'], [class*='overflow-x-scroll']");
      })
      .slice(0, 4)
      .map((el) => `${el.tagName.toLowerCase()}.${String((el as HTMLElement).className).slice(0, 50)} right=${Math.round(el.getBoundingClientRect().right)}`);
    return { pageWidth: document.documentElement.scrollWidth, vw, wide };
  });
}

for (const vp of VIEWPORTS) {
  test.describe(`${vp.name} ${vp.width}px`, () => {
    test.use({ viewport: { width: vp.width, height: vp.height } });

    test("public pages never scroll sideways", async ({ page }) => {
      for (const path of PUBLIC_PAGES) {
        await page.goto(path);
        await page.waitForLoadState("networkidle");
        const r = await overflowReport(page);
        expect(r.pageWidth, `${path} is ${r.pageWidth}px wide on a ${r.vw}px screen; wide: ${r.wide.join(" | ")}`).toBeLessThanOrEqual(r.vw + 1);
      }
    });

    test("the header stays a sensible height", async ({ page }) => {
      await page.goto("/");
      const h = await page.locator("header").first().evaluate((el) => Math.round(el.getBoundingClientRect().height));
      // A sticky header must not eat the screen on a phone.
      if (vp.width < 640) expect(h, `header is ${h}px tall`).toBeLessThanOrEqual(96);
      if (vp.width < 1024) expect(h).toBeLessThanOrEqual(130);
    });

    test("dashboard fills the screen and lays its cards out in columns on laptops", async ({ page }) => {
      await signInAsTestMember(page);
      await page.goto("/dashboard");
      await page.waitForLoadState("networkidle");
      const r = await overflowReport(page);
      expect(r.pageWidth, `/dashboard is ${r.pageWidth}px wide on a ${r.vw}px screen; wide: ${r.wide.join(" | ")}`).toBeLessThanOrEqual(r.vw + 1);

      const { width, columns } = await page.evaluate(() => {
        const box = document.querySelector("main div.mx-auto") as HTMLElement;
        const grid = box.querySelector(":scope > div.grid") as HTMLElement;
        return {
          width: Math.round(box.getBoundingClientRect().width),
          columns: getComputedStyle(grid).gridTemplateColumns.split(" ").length,
        };
      });
      const expected = Math.min(vp.width - 56, 1000);
      expect(width, `/dashboard content is ${width}px wide, expected at least ${expected}px`).toBeGreaterThanOrEqual(expected);
      expect(columns, `status cards use ${columns} column(s) at ${vp.width}px`).toBe(vp.width >= 1024 ? 2 : 1);
    });

    test("member pages never scroll sideways and use the space", async ({ page }) => {
      await signInAsTestMember(page);
      for (const path of MEMBER_PAGES) {
        await page.goto(path);
        await page.waitForLoadState("networkidle");
        const r = await overflowReport(page);
        expect(r.pageWidth, `${path} is ${r.pageWidth}px wide on a ${r.vw}px screen; wide: ${r.wide.join(" | ")}`).toBeLessThanOrEqual(r.vw + 1);

        // The page's main content column should fill the screen less a small
        // margin, up to a roomy cap (about 1000px at laptop, more at 2xl).
        const w = await page.locator("main section > div").first().evaluate((el) => Math.round(el.getBoundingClientRect().width));
        const expected = Math.min(vp.width - 56, 1000);
        expect(w, `${path} content is ${w}px wide, expected at least ${expected}px`).toBeGreaterThanOrEqual(expected);
      }
    });
  });
}
