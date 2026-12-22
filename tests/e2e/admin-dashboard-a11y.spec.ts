import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { signInAsTestAdmin } from "./helpers/auth";

function summarize(violations: { id: string; nodes: { html: string }[] }[]) {
  return violations
    .map((v) => `${v.id}: ${v.nodes.slice(0, 6).map((n) => n.html.slice(0, 110)).join(" | ")}`)
    .join("\n");
}

// Accessibility scan of the admin dashboard in light and dark. Read-only: it
// only loads the page and flips the theme toggle (a localStorage value).
// Run it scoped: npx playwright test tests/e2e/admin-dashboard-a11y.spec.ts
test.describe("admin dashboard accessibility", () => {
  test("has no serious violations in light mode", async ({ page }) => {
    await signInAsTestAdmin(page);
    await page.goto("/admin");
    await expect(page.getByRole("heading", { name: "Fixer Nation Command Center", level: 1 })).toBeVisible();
    const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
    const serious = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
    expect(serious, summarize(serious)).toEqual([]);
  });

  test("dark mode toggle works and has no serious violations", async ({ page }) => {
    await signInAsTestAdmin(page);
    await page.goto("/admin");
    await page.getByRole("button", { name: "Switch to dark mode" }).click();
    await expect(page.getByRole("button", { name: "Switch to light mode" })).toBeVisible();
    const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
    const serious = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
    expect(serious, summarize(serious)).toEqual([]);
    // Leave the saved choice as we found it.
    await page.getByRole("button", { name: "Switch to light mode" }).click();
  });

  test("current page is marked in the navigation", async ({ page }) => {
    await signInAsTestAdmin(page);
    await page.goto("/admin");
    await expect(page.locator('a[aria-current="page"]').first()).toHaveText("Command Center");
  });
});
