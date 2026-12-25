import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { signInAsTestAdmin, signInAsTestMember } from "./helpers/auth";

// Fixer Market ledger page (SP-M1d). Written for the Preview site only. It
// posts nothing to the ledger: those rows are append-only and no teardown can
// remove them. The commission check does write an audit entry, by design.
//
// Optional settings for the commission check:
//   TEST_MARKET_SELF_CODE   a promo code owned by the seeded seller's owner
//   TEST_MARKET_SELLER_NAME seeded seller to pick (default "Preview Seller One")
// Run scoped, against a Preview URL, never production:
//   npx playwright test tests/e2e/market-ledger.spec.ts
const SELLER_NAME = process.env.TEST_MARKET_SELLER_NAME ?? "Preview Seller One";
const SELF_CODE = process.env.TEST_MARKET_SELF_CODE;

test("a member can't open the ledger or its APIs", async ({ page }) => {
  await signInAsTestMember(page);
  await page.goto("/admin/market/ledger");
  await expect(page).not.toHaveURL(/\/admin\/market/);
  expect([401, 403]).toContain((await page.request.get("/api/admin/market/ledger")).status());
  expect([401, 403]).toContain((await page.request.get("/api/admin/market/ledger/commission")).status());
  expect([401, 403]).toContain((await page.request.post("/api/admin/market/commission-check", { data: {} })).status());
});

test("an admin can read the ledger but not run the Stripe comparison", async ({ page }) => {
  await signInAsTestAdmin(page);
  await page.goto("/admin/market/ledger");
  await expect(page.getByRole("heading", { level: 1, name: "Ledger" })).toBeVisible();
  await page.getByRole("button", { name: "Compare with Stripe" }).click();
  await expect(page).toHaveURL(/tab=reconcile/);
  await expect(page.getByRole("button", { name: "Compare", exact: true })).toBeDisabled();
  const now = new Date();
  const res = await page.request.post("/api/admin/market/ledger/reconcile", { data: { from: new Date(now.getTime() - 86_400_000).toISOString(), to: now.toISOString() } });
  expect(res.status()).toBe(403);
});

test("an admin can see what affiliates are owed in commission", async ({ page }) => {
  await signInAsTestAdmin(page);
  await page.goto("/admin/market/ledger");
  await page.getByRole("button", { name: "Commission owed" }).click();
  await expect(page).toHaveURL(/tab=commission/);
  await expect(page.getByTestId("commission-payable")).toContainText("Commission payable");
  await expect(page.getByRole("link", { name: "Go to the payout queue" })).toHaveAttribute("href", "/admin/commissions");
});

for (const theme of ["light", "dark"]) {
  test(`no accessibility problems in ${theme} mode`, async ({ page }) => {
    if (theme === "dark") await page.addInitScript(() => window.localStorage.setItem("fn_admin_theme", "dark"));
    await signInAsTestAdmin(page);
    for (const tab of ["entries", "reconcile", "commission", "check"]) {
      await page.goto("/admin/market/ledger?tab=" + tab);
      await expect(page.getByRole("heading", { level: 1, name: "Ledger" })).toBeVisible();
      expect((await new AxeBuilder({ page }).include("main").analyze()).violations, tab).toEqual([]);
    }
  });
}

test("a seller's own code is blocked on their items", async ({ page }) => {
  test.skip(!SELF_CODE, "Set TEST_MARKET_SELF_CODE to a code owned by the seeded seller's owner.");
  await signInAsTestAdmin(page);
  await page.goto("/admin/market/ledger?tab=check");
  await page.getByLabel("Promo code").fill(SELF_CODE!);
  await page.locator("#t-seller").fill(SELLER_NAME);
  await page.getByRole("button", { name: new RegExp(SELLER_NAME) }).click();
  await page.getByRole("button", { name: "Check", exact: true }).click();
  const result = page.getByTestId("commission-check-result");
  await expect(result).toContainText("Blocked");
  await expect(result).toContainText("seller's owner");
});
