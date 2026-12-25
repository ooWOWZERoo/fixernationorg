import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { signInAsTestAdmin, signInAsTestSuperAdmin } from "./helpers/auth";

// Fixer Market payout holds, reserves and the payout pause (SP-M5a-2). Preview only, never production.
// AUTHORED, NOT RUN: it needs a Preview URL.
//
// The last test pauses payouts on that Preview site for a moment and starts them again. It needs the Super Admin test
// account (see helpers/auth.ts), and is skipped unless TEST_MARKET_PAUSE=on. Reserve amounts are covered by
// tests/unit/market-reserve-db.test.mjs, because they need a payout date in the past.
// Run scoped:
//   npx playwright test tests/e2e/market-payout-holds.spec.ts
const PAUSE = (process.env.TEST_MARKET_PAUSE ?? "off").toLowerCase() === "on";

async function expectNoSeriousViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).include("main").analyze();
  expect(violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => page.url() + ": " + v.id)).toEqual([]);
}

test("an admin sees holds and reserves, and can't pause payouts", async ({ page }) => {
  await signInAsTestAdmin(page);
  await page.goto("/admin/market/payouts");
  await expect(page.getByTestId("payout-holds")).toBeVisible();
  await expect(page.getByTestId("seller-reserves")).toBeVisible();
  await expect(page.getByTestId("pause-payouts")).toHaveCount(0);
  expect((await page.request.post("/api/admin/market/payouts/pause", { data: { paused: true, reason: "Not allowed" } })).status()).toBe(403);
  expect((await page.request.get("/api/admin/market/payouts/holds?reason=NOT_A_REASON")).status()).toBe(400);
  await expectNoSeriousViolations(page);
});

test("a Super Admin pauses payouts with a reason and starts them again", async ({ page }) => {
  test.skip(!PAUSE, "Set TEST_MARKET_PAUSE=on to pause payouts on the Preview site.");
  await signInAsTestSuperAdmin(page);
  // The general switch route has no reason to give, so it refuses.
  expect((await page.request.post("/api/admin/market/flags", { data: { key: "market.payoutsPaused", value: "1" } })).status()).toBe(400);
  await page.goto("/admin/market/payouts");
  await page.getByRole("button", { name: "Pause payouts" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("button", { name: "Pause payouts" })).toBeDisabled();
  await dialog.getByLabel("Why?").fill("Test run: checking the pause");
  await dialog.getByRole("button", { name: "Pause payouts" }).click();
  try {
    await expect(page.getByTestId("payouts-paused")).toContainText("Test run: checking the pause");
    await expect(page.getByRole("button", { name: "Run now" })).toHaveCount(0);
    await expectNoSeriousViolations(page);
  } finally {
    expect((await page.request.post("/api/admin/market/payouts/pause", { data: { paused: false, reason: "Test run is over" } })).ok()).toBe(true);
  }
  await page.reload();
  await expect(page.getByTestId("payouts-paused")).toHaveCount(0);
});
