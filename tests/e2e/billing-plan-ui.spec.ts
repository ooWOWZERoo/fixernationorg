import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { signInAsTestMember } from "./helpers/auth";

function summarize(violations: { id: string; nodes: { html: string }[] }[]) {
  return violations
    .map((v) => `${v.id}: ${v.nodes.slice(0, 6).map((n) => n.html.slice(0, 110)).join(" | ")}`)
    .join("\n");
}

// Read-only checks for Billing and My Fixer Plan. Nothing is created or
// changed. Run scoped:
//   npx playwright test tests/e2e/billing-plan-ui.spec.ts

test("billing has no serious accessibility violations", async ({ page }) => {
  await signInAsTestMember(page);
  await page.goto("/account/billing");
  await expect(page.getByRole("heading", { name: "Billing", level: 1 })).toBeVisible();
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  const serious = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(serious, summarize(serious)).toEqual([]);
});

test("billing shows how fresh the page is", async ({ page }) => {
  await signInAsTestMember(page);
  await page.goto("/account/billing");
  await expect(page.getByText(/Updated (just now|\d+ min ago)/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Refresh" })).toBeVisible();
});

test("my fixer plan has no serious accessibility violations", async ({ page }) => {
  await signInAsTestMember(page);
  await page.goto("/account/my-plan");
  await expect(page.getByRole("heading", { name: "My Fixer Plan", level: 1 })).toBeVisible();
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  const serious = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(serious, summarize(serious)).toEqual([]);
});

test("the new-plan dialog is labelled and Escape closes it", async ({ page }) => {
  await signInAsTestMember(page);
  await page.goto("/account/my-plan");
  await page.getByRole("button", { name: "New plan" }).click();
  const dialog = page.getByRole("dialog", { name: "New plan" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("Plan name")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
});
