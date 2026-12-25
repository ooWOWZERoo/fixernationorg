import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { signInAsTestAdmin, signInAsTestMember, signInAsTestProvider, signInAsTestSeller } from "./helpers/auth";

// Fixer Market seller fulfilment (SP-M3c). Preview only, never production.
// AUTHORED, NOT RUN: it needs a Preview URL with checkout open.
//
// Needs the same setup as market-orders.spec.ts: seeded test data, market.enabled and
// market.checkoutEnabled on, Stripe mode "simulated", seller 1 set up. Set TEST_MARKET_CHECKOUT=on
// once that's true. The market.rules.* settings must be filled in (the M3a migration does it).
// Every run buys one candle for the test member (using the test payment button, so no money moves),
// then the test seller ships it and the test member says it arrived. That sends the test buyer and
// the test seller a few emails. Nothing here changes the automatic-delivery days.
// Run scoped:
//   npx playwright test tests/e2e/market-fulfilment.spec.ts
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

test("seller order pages and APIs are closed to people who aren't the seller", async ({ page }) => {
  expect((await page.request.post("/api/market/seller/orders/not-an-order/ship", { data: {} })).ok()).toBe(false);
  expect((await page.request.post("/api/admin/market/auto-delivery")).ok()).toBe(false);
  await signInAsTestProvider(page);
  expect((await page.goto("/account/seller/orders/not-an-order"))?.status()).toBe(404);
  for (const route of ["accept", "ship", "tracking"]) expect((await page.request.post("/api/market/seller/orders/not-an-order/" + route, { data: {} })).status(), route).toBe(404);
  expect((await page.request.post("/api/market/orders/not-an-order/received", { data: { subOrderId: "x" } })).status()).toBe(404);
  expect((await page.request.post("/api/admin/market/auto-delivery")).ok()).toBe(false);
});

test.describe("checkout on", () => {
  test.skip(!ON, "Open checkout in Preview and set TEST_MARKET_CHECKOUT=on.");
  test.describe.configure({ mode: "serial" });
  let orderId = "";
  let partUrl = "";

  test("the seller sees the order, and can't ship it without tracking", async ({ page }) => {
    await signInAsTestMember(page);
    orderId = await paidOrder(page);
    await signInAsTestSeller(page);
    await page.goto("/account/seller/orders");
    const row = page.getByTestId("seller-order").first();
    await expect(row).toContainText("Preview Beeswax Candle");
    await expect(row).toContainText("Ready to ship");
    await expectNoSeriousViolations(page);
    await row.getByRole("link", { name: "Open and ship" }).click();
    partUrl = new URL(page.url()).pathname;
    await expect(page.getByTestId("delivery-address")).toBeVisible();
    await page.getByRole("button", { name: "Mark as shipped" }).click();
    await expect(page.getByText(/Enter the tracking number/)).toBeVisible();
    await expect(page.getByTestId("order-status")).toContainText("Ready to ship");
    await expectNoSeriousViolations(page);
  });

  test("another seller or a member can't open it", async ({ page }) => {
    await signInAsTestMember(page);
    expect((await page.goto(partUrl))?.status()).toBe(404);
    await signInAsTestProvider(page);
    expect((await page.goto(partUrl))?.status()).toBe(404);
  });

  test("the seller ships it with tracking and can fix a typo", async ({ page }) => {
    await signInAsTestSeller(page);
    await page.goto(partUrl);
    await page.getByLabel("Tracking number").fill("1Z999AA10123456784");
    await page.getByRole("button", { name: "Mark as shipped" }).click();
    await expect(page.getByTestId("shipped-details")).toContainText("1Z999AA10123456784");
    await page.getByText("Fix the tracking details").click();
    await page.getByLabel("Tracking number").fill("1Z999AA10123456785");
    await page.getByRole("button", { name: "Save tracking details" }).click();
    await expect(page.getByTestId("shipped-details")).toContainText("1Z999AA10123456785");
    await expectNoSeriousViolations(page);
  });

  test("the buyer sees the tracking and says it arrived", async ({ page }) => {
    await signInAsTestMember(page);
    await page.goto("/account/market-orders/" + orderId);
    await expect(page.getByTestId("tracking-number")).toHaveText("1Z999AA10123456785");
    await expectNoSeriousViolations(page);
    await page.getByRole("button", { name: "I received it" }).click();
    await expect(page.getByRole("button", { name: "I received it" })).toHaveCount(0);
    await expect(page.getByTestId("delivery")).toContainText("Delivered");
  });

  test("the seller sees it delivered, and an admin sees the whole story", async ({ page }) => {
    await signInAsTestSeller(page);
    await page.goto(partUrl);
    await expect(page.getByTestId("delivered-details")).toContainText("The buyer confirmed it arrived");
    await expect(page.getByTestId("delivered-details")).toContainText("payout wait ends");
    await signInAsTestAdmin(page);
    await page.goto("/admin/market/orders/" + orderId);
    await expect(page.getByTestId("admin-delivered")).toContainText("The buyer confirmed it arrived");
    await expectNoSeriousViolations(page);
  });

  test("an admin can run automatic delivery from the Marketplace page", async ({ page }) => {
    await signInAsTestAdmin(page);
    await page.goto("/admin/market");
    await page.getByTestId("auto-delivery-panel").getByRole("button", { name: "Run now" }).click();
    await expect(page.getByTestId("auto-delivery-panel").getByRole("status")).not.toBeEmpty();
    await expectNoSeriousViolations(page);
  });
});
