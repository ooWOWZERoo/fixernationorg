import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { signInAsTestMember } from "./helpers/auth";

function summarize(violations: { id: string; nodes: { html: string }[] }[]) {
  return violations
    .map((v) => `${v.id}: ${v.nodes.slice(0, 6).map((n) => n.html.slice(0, 110)).join(" | ")}`)
    .join("\n");
}

// Read-only checks for My profile: typing updates the preview, nothing is saved.
// Run scoped: npx playwright test tests/e2e/profile-ui.spec.ts
test("preview follows the form without saving, and the page has no serious accessibility violations", async ({ page }) => {
  await signInAsTestMember(page);
  await page.goto("/account/profile");

  await page.getByLabel("Headline").fill("QA preview headline");
  await expect(page.getByText("QA preview headline").first()).toBeVisible();

  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  const serious = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(serious, summarize(serious)).toEqual([]);

  // Not saved: a reload brings back the stored value.
  await page.reload();
  await expect(page.getByLabel("Headline")).not.toHaveValue("QA preview headline");
});
