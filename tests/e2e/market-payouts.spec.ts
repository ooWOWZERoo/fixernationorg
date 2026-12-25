import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { signInAsTestAdmin, signInAsTestMember, signInAsTestProvider, signInAsTestSeller, signInAsTestSuperAdmin } from "./helpers/auth";

// Fixer Market payouts, holds, refunds and seller cancellations (SP-M3d-1). Preview only, never production.
// AUTHORED, NOT RUN: it needs a Preview URL with checkout open.
//
// Needs the same setup as market-orders.spec.ts: seeded test data, market.enabled and market.checkoutEnabled on,
// Stripe mode "simulated", seller 1 set up. Set TEST_MARKET_CHECKOUT=on once that's true.
// Refunds, holds and "Run now" need the Super Admin test account (see helpers/auth.ts).
// Every run buys two candles for the test member with the test payment button, so no money moves. One is canceled by
// the test seller and one is refunded by the Super Admin. That sends the test accounts a few emails.
// Run scoped:
//   npx playwright test tests/e2e/market-payouts.spec.ts
const ON = (process.env.TEST_MARKET_CHECKOUT ?? "off").toLowerCase() === "on";

/** A test order that is paid. Returns the order id. */
async function paidOrder(page: Page): Promise<string> {
  await page.goto("/market/l/preview-beeswax-candle");
  await page.getByRole("button", { name: "Add to cart" }).click();
  await expect(page.getByText("Added to your cart.")).toBeVisible();
  await page.goto("/market/checkout");
  await page.getByRole("checkbox", { name: /buyer terms/ }).check();
  await page.getByRole("button", { name: "Continue to payment" }).click();
  await expect(page).toHaveURL(/\/account\/market-orders\/[^/?]+\?checkout=success/);
  await page.getByRole("button", { name: "Simulate payment" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Thanks for your order");
  return new URL(page.url()).pathname.split("/").pop()!;
}

async function expectNoSeriousViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).include("main").analyze();
  expect(violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => page.url() + ": " + v.id)).toEqual([]);
}

test("money pages and APIs are closed to everyone who isn't an admin", async ({ page }) => {
  const closed = async () => {
    expect((await page.request.get("/api/admin/market/payouts")).ok()).toBe(false);
    expect((await page.request.get("/api/admin/market/payouts/holds")).ok()).toBe(false);
    for (const route of ["/api/admin/market/payouts/run", "/api/admin/market/payouts/pause", "/api/admin/market/holds", "/api/admin/market/orders/not-an-order/refund", "/api/market/seller/orders/not-an-order/cancel"]) {
      expect((await page.request.post(route, { data: {} })).ok(), route).toBe(false);
    }
  };
  await closed();
  await signInAsTestProvider(page);
  await closed();
  await page.goto("/admin/market/payouts");
  await expect(page).not.toHaveURL(/\/admin\/market\/payouts/);
});

test("an admin sees payouts, and only a Super Admin can run them", async ({ page }) => {
  await signInAsTestAdmin(page);
  await page.goto("/admin/market/payouts");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Payouts");
  await expect(page.getByTestId("payout-status")).toBeVisible();
  await expect(page.getByTestId("due-payouts")).toBeVisible();
  await expect(page.getByTestId("seller-debts")).toBeVisible();
  await expect(page.getByRole("button", { name: "Run now" })).toHaveCount(0);
  for (const route of ["/api/admin/market/payouts/run", "/api/admin/market/holds", "/api/admin/market/orders/not-an-order/refund"]) {
    expect((await page.request.post(route, { data: {} })).status(), route).toBe(403);
  }
  await expectNoSeriousViolations(page);
  await signInAsTestSuperAdmin(page);
  await page.goto("/admin/market/payouts");
  await expect(page.getByRole("button", { name: "Run now" })).toBeVisible();
});

test.describe("checkout on", () => {
  test.skip(!ON, "Open checkout in Preview and set TEST_MARKET_CHECKOUT=on.");
  test.describe.configure({ mode: "serial" });

  test("the seller cancels an order they can't send, and the buyer is refunded", async ({ page }) => {
    await signInAsTestMember(page);
    const orderId = await paidOrder(page);
    await signInAsTestSeller(page);
    await page.goto("/account/seller/orders");
    await page.getByTestId("seller-order").first().getByRole("link", { name: "Open and ship" }).click();
    await page.getByTestId("cancel-order").click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("button", { name: "Cancel and refund" })).toBeDisabled();
    await dialog.getByLabel(/Why are you canceling/).fill("Test run: out of candles");
    await expectNoSeriousViolations(page);
    await dialog.getByRole("button", { name: "Cancel and refund" }).click();
    await expect(page.getByTestId("order-status")).toContainText("Canceled");
    await expect(page.getByTestId("ended-details")).toContainText("You canceled this order");
    await signInAsTestMember(page);
    await page.goto("/account/market-orders/" + orderId);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("This order was refunded");
    await expect(page.getByTestId("refunded")).toBeVisible();
    await expectNoSeriousViolations(page);
  });

  test("a Super Admin holds a payout, releases it, and refunds part of an order", async ({ page }) => {
    await signInAsTestMember(page);
    const orderId = await paidOrder(page);
    await signInAsTestSuperAdmin(page);
    await page.goto("/admin/market/orders/" + orderId);
    await page.getByRole("button", { name: "Hold payout" }).first().click();
    await page.getByRole("dialog").getByLabel("Why?").fill("Test run: checking holds");
    await page.getByRole("dialog").getByRole("button", { name: "Hold payout" }).click();
    await expect(page.getByTestId("holds")).toContainText("Held by an admin");
    await page.getByTestId("holds").getByRole("button", { name: "Release" }).click();
    await page.getByRole("dialog").getByLabel("Why?").fill("Test run: all fine");
    await page.getByRole("dialog").getByRole("button", { name: "Release hold" }).click();
    await expect(page.getByTestId("holds")).toContainText("Released");

    const form = page.getByTestId("refund-form");
    await form.getByLabel(/Preview Beeswax Candle/).fill("1.00");
    await form.getByTestId("refund-reason").fill("Test run: small dent");
    await form.getByTestId("refund-waive").check();
    await expect(form.getByRole("button", { name: "See what this does" })).toBeDisabled();
    await form.getByTestId("waiver-reason").fill("Test run: our mistake");
    await form.getByRole("button", { name: "See what this does" }).click();
    await expect(page.getByTestId("refund-preview")).toContainText("Gets back");
    await expectNoSeriousViolations(page);
    await page.getByRole("dialog").getByRole("button", { name: /^Refund \$1\./ }).click();
    await expect(page.getByTestId("refund-list")).toContainText("Refunded");
    // Our own refund must never show up as one that somebody made in Stripe.
    await expect(page.getByTestId("review-reason")).toHaveCount(0);
    await expectNoSeriousViolations(page);
  });
});
