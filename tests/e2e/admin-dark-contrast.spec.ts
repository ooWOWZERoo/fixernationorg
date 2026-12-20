import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { signInAsTestAdmin } from "./helpers/auth";

// Read-only sweep: opens each admin list page in dark mode and checks colour
// contrast only. Collects every page before failing so one run shows the whole
// picture. Run scoped:
//   npx playwright test tests/e2e/admin-dark-contrast.spec.ts --retries=0
const ROUTES = [
  "/admin",
  "/admin/users",
  "/admin/applications",
  "/admin/products",
  "/admin/book-orders",
  "/admin/contacts",
  "/admin/campaigns",
  "/admin/lists",
  "/admin/affiliates",
  "/admin/commissions",
  "/admin/blog",
  "/admin/resources",
  "/admin/morning-boost",
  "/admin/events",
  "/admin/groups",
  "/admin/settings",
  "/admin/audit",
  "/admin/release-notes",
  "/admin/automations",
  "/admin/territories",
  "/admin/email-templates",
  "/admin/media",
];

test("admin pages meet colour contrast in dark mode", async ({ page }) => {
  test.setTimeout(240000);
  await signInAsTestAdmin(page);
  await page.addInitScript(() => window.localStorage.setItem("fn_admin_theme", "dark"));

  const report: string[] = [];
  for (const route of ROUTES) {
    await page.goto(route);
    await page.waitForLoadState("networkidle");
    // The sidebar is shared by every page, so it is checked once below.
    const results = await new AxeBuilder({ page }).withRules(["color-contrast"]).exclude("aside").analyze();
    const bad = results.violations.flatMap((v) => v.nodes);
    if (bad.length > 0) {
      const sample = bad
        .slice(0, 6)
        .map((n) => n.html.replace(/\s+/g, " ").slice(0, 120))
        .join("  ||  ");
      report.push(`${route}: ${bad.length} spot(s). e.g. ${sample}`);
    }
  }
  await page.goto("/admin");
  await page.waitForLoadState("networkidle");
  const side = await new AxeBuilder({ page }).withRules(["color-contrast"]).include("aside").analyze();
  const sideBad = side.violations.flatMap((v) => v.nodes);
  if (sideBad.length > 0) {
    report.push(`sidebar: ${sideBad.length} spot(s). e.g. ${sideBad.slice(0, 4).map((n) => n.html.replace(/\s+/g, " ").slice(0, 120)).join("  ||  ")}`);
  }
  expect(report, "\n" + report.join("\n")).toEqual([]);
});
