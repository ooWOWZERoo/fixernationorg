import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { signInAsTestAdmin } from "./helpers/auth";

function summarize(violations: { id: string; nodes: { html: string }[] }[]) {
  return violations
    .map((v) => `${v.id}: ${v.nodes.slice(0, 6).map((n) => n.html.slice(0, 110)).join(" | ")}`)
    .join("\n");
}

// Read-only checks for the admin Users list: nothing is edited. Run scoped:
//   npx playwright test tests/e2e/admin-users-ui.spec.ts

test("has no serious accessibility violations in light and dark", async ({ page }) => {
  await signInAsTestAdmin(page);
  await page.goto("/admin/users");
  await expect(page.getByRole("heading", { name: "Users", level: 1 })).toBeVisible();
  let results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  let serious = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(serious, `light\n${summarize(serious)}`).toEqual([]);

  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  serious = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(serious, `dark\n${summarize(serious)}`).toEqual([]);
  await page.getByRole("button", { name: "Switch to light mode" }).click();
});

test("every user's role and staff selects have a name", async ({ page }) => {
  await signInAsTestAdmin(page);
  await page.goto("/admin/users?show=test");
  const selects = page.locator("tbody select");
  const n = await selects.count();
  for (let i = 0; i < n; i++) {
    await expect(selects.nth(i)).toHaveAttribute("aria-label", /^(Membership role|Staff access) for .+@.+/);
  }
});

test("filters narrow the list, show up in the address, and survive a reload", async ({ page }) => {
  await signInAsTestAdmin(page);
  await page.goto("/admin/users?show=test");
  const total = await page.locator("tbody tr").count();

  await page.getByRole("button", { name: /^Unverified email/ }).click();
  await expect(page.getByRole("button", { name: /^Unverified email/ })).toHaveAttribute("aria-pressed", "true");
  await expect(page).toHaveURL(/filter=unverified/);
  const rows = page.locator("tbody tr");
  const n = await rows.count();
  expect(n).toBeLessThanOrEqual(total);
  for (let i = 0; i < n; i++) {
    await expect(rows.nth(i)).toContainText("Unverified");
  }

  await page.reload();
  await expect(page.getByRole("button", { name: /^Unverified email/ })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByLabel("Show test/QA accounts")).toBeChecked();

  // Pressing the same tile again clears it.
  await page.getByRole("button", { name: /^Unverified email/ }).click();
  await expect(page.getByRole("button", { name: /^Unverified email/ })).toHaveAttribute("aria-pressed", "false");
  await expect(page).not.toHaveURL(/filter=/);
});

test("a search with no match says so and can be cleared", async ({ page }) => {
  await signInAsTestAdmin(page);
  await page.goto("/admin/users");
  await page.getByLabel("Search").fill("zz-no-such-person-zz");
  await expect(page.getByText("No users match this view.")).toBeVisible();
  await page.getByRole("button", { name: "Clear the search and filter" }).click();
  await expect(page.getByText("No users match this view.")).not.toBeVisible();
  await expect(page.getByLabel("Search")).toHaveValue("");
});
