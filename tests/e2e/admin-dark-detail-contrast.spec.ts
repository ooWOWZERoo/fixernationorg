import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { signInAsTestAdmin } from "./helpers/auth";

// Read-only sweep of admin detail, "new" and builder pages in dark mode.
// For each section it opens the list, follows the first record link it finds,
// and also opens the section's /new page when there is one. Nothing is
// submitted. Run scoped:
//   npx playwright test tests/e2e/admin-dark-detail-contrast.spec.ts --retries=0
const SECTIONS = [
  "users",
  "applications",
  "products",
  "contacts",
  "campaigns",
  "lists",
  "affiliates",
  "blog",
  "resources",
  "morning-boost",
  "events",
  "groups",
  "release-notes",
  "automations",
  "territories",
  "email-templates",
  "pathways",
  "challenges",
  "book-orders",
  "custom-fields",
];

test("admin detail and builder pages meet colour contrast in dark mode", async ({ page }) => {
  test.setTimeout(480000);
  await signInAsTestAdmin(page);
  await page.addInitScript(() => window.localStorage.setItem("fn_admin_theme", "dark"));

  const report: string[] = [];
  const visited: string[] = [];

  async function scan(path: string) {
    const res = await page.goto(path);
    if (!res || res.status() >= 400) return;
    await page.waitForLoadState("networkidle");
    visited.push(path);
    // The sidebar is covered by the list-page sweep.
    const results = await new AxeBuilder({ page }).withRules(["color-contrast"]).exclude("aside").analyze();
    const bad = results.violations.flatMap((v) => v.nodes);
    if (bad.length > 0) {
      const sample = bad
        .slice(0, 5)
        .map((n) => n.html.replace(/\s+/g, " ").slice(0, 130))
        .join("  ||  ");
      report.push(`${path}: ${bad.length} spot(s). e.g. ${sample}`);
    }
  }

  for (const section of SECTIONS) {
    await page.goto(`/admin/${section}`);
    await page.waitForLoadState("networkidle");
    const hrefs = await page
      .locator(`a[href^="/admin/${section}/"]`)
      .evaluateAll((els) => els.map((e) => (e as HTMLAnchorElement).getAttribute("href") || ""));
    const record = hrefs.find((h) => {
      const rest = h.slice(`/admin/${section}/`.length).split(/[?#]/)[0];
      return rest && !rest.includes("/") && rest !== "new";
    });
    if (record) await scan(record);
    await scan(`/admin/${section}/new`);
  }

  console.log("scanned:", visited.join(", "));
  expect(visited.length, "no detail pages were found to scan").toBeGreaterThan(5);
  expect(report, "\n" + report.join("\n")).toEqual([]);
});
