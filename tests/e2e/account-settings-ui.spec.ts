import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { signInAsTestMember } from "./helpers/auth";

// Read-only checks for the Account settings page. Saves are mocked, so nothing
// is written and no email is sent. Run scoped:
//   npx playwright test tests/e2e/account-settings-ui.spec.ts

test("has no serious accessibility violations", async ({ page }) => {
  await signInAsTestMember(page);
  await page.goto("/account");
  await expect(page.getByRole("heading", { name: "Account Settings", level: 1 })).toBeVisible();
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  const serious = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(serious, JSON.stringify(serious.map((v) => v.id))).toEqual([]);
});

test("a failed email-preference save puts the checkbox back and says so", async ({ page }) => {
  await signInAsTestMember(page);
  await page.route("**/api/account/settings", (route) =>
    route.request().method() === "PUT"
      ? route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Nope." }) })
      : route.continue()
  );
  await page.goto("/account");
  const box = page.getByRole("checkbox", { name: /Newsletter/i });
  const before = await box.isChecked();
  await box.click();
  await expect(page.getByRole("alert")).toContainText("Nope.");
  expect(await box.isChecked()).toBe(before);
});

test("related links point at real pages", async ({ page }) => {
  await signInAsTestMember(page);
  await page.goto("/account");
  const nav = page.getByRole("navigation", { name: "Related account pages" });
  await expect(nav.getByRole("link", { name: /Security/ })).toHaveAttribute("href", "/account/security");
  await expect(nav.getByRole("link", { name: /Billing/ })).toHaveAttribute("href", "/account/billing");
  await expect(nav.getByRole("link", { name: /My profile/ })).toHaveAttribute("href", "/account/profile");
});
