import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { signInAsTestAdmin, signInAsTestMember, signInAsTestProvider } from "./helpers/auth";

// Fixer Market orders and test payments (SP-M3b). Preview only, never production.
// AUTHORED, NOT RUN: it needs a Preview URL with checkout open.
//
// Needs the same setup as market-checkout.spec.ts: seeded test data, market.enabled and
// market.checkoutEnabled on, Stripe mode "simulated", seller 1 set up. Set TEST_MARKET_CHECKOUT=on
// once that's true. Every run buys one candle for the test member and sends the test buyer and the
// test seller one email each.
// Run scoped:
//   npx playwright test tests/e2e/market-orders.spec.ts
const ON = (process.env.TEST_MARKET_CHECKOUT ?? "off").toLowerCase() === "on";

/** Gets to the order page with a test order that isn't paid. Returns its id. */
async function checkOut(page: Page): Promise<string> {
  await page.goto("/market/l/preview-beeswax-candle");
  await page.getByRole("button", { name: "Add to cart" }).click();
  await expect(page.getByText("Added to your cart.")).toBeVisible();
  await page.goto("/market/checkout");
  await page.getByRole("checkbox", { name: /buyer terms/ }).check();
  await page.getByRole("button", { name: "Continue to payment" }).click();
  await expect(page).toHaveURL(/\/account\/market-orders\/[^/?]+\?checkout=success/);
  return new URL(page.url()).pathname.split("/").pop()!;
}

async function expectNoSeriousViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).include("main").analyze();
  expect(violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => page.url() + ": " + v.id)).toEqual([]);
}

test("order pages and APIs are closed to people who shouldn't see them", async ({ page }) => {
  expect((await page.request.get("/api/admin/market/orders")).ok()).toBe(false);
  await signInAsTestProvider(page);
  expect((await page.goto("/account/market-orders/not-an-order"))?.status()).toBe(404);
  expect((await page.request.get("/api/admin/market/orders")).ok()).toBe(false);
  expect((await page.request.post("/api/market/orders/not-an-order/simulate-payment", { data: {} })).status()).toBe(404);
});

test.describe("checkout on", () => {
  test.skip(!ON, "Open checkout in Preview and set TEST_MARKET_CHECKOUT=on.");
  test.describe.configure({ mode: "serial" });
  let orderId = "";

  test("a buyer pays for a test order, and the cart is empty afterwards", async ({ page }) => {
    await signInAsTestMember(page);
    orderId = await checkOut(page);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Your test order is ready to pay");
    await page.getByRole("checkbox", { name: /fee pending/ }).check();
    await page.getByRole("button", { name: "Simulate payment" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Thanks for your order");
    await expect(page.getByTestId("order-part")).toContainText("Preview Beeswax Candle");
    await expect(page.getByTestId("simulate-payment")).toHaveCount(0);
    await expectNoSeriousViolations(page);
    await page.goto("/account/market-orders");
    await expect(page.getByTestId("market-order").first()).toContainText("Paid");
    await expectNoSeriousViolations(page);
    await page.goto("/market/cart");
    await expect(page.getByText("Preview Beeswax Candle")).toHaveCount(0);
  });

  test("nobody else can open the order", async ({ page }) => {
    await signInAsTestProvider(page);
    expect((await page.goto("/account/market-orders/" + orderId))?.status()).toBe(404);
  });

  test("an admin settles the fee and sees what a dispute does", async ({ page }) => {
    await signInAsTestAdmin(page);
    await page.goto("/admin/market/orders/" + orderId);
    await expect(page.getByText("Paid, fee pending")).toBeVisible();
    await page.getByRole("button", { name: "Settle fee" }).click();
    await expect(page.getByText(/hasn't worked out its fee yet/)).toBeVisible();
    await page.getByRole("button", { name: "Report the Stripe fee" }).click();
    await expect(page.getByRole("button", { name: "Settle fee" })).toHaveCount(0);
    await expect(page.getByTestId("journals")).toContainText("Processing fee");
    await page.getByRole("button", { name: "Simulate a dispute" }).click();
    await expect(page.getByTestId("holds")).toContainText("Payment disputed");
    await expectNoSeriousViolations(page);
    await page.goto("/admin/market/orders?view=review");
    await expect(page.getByRole("row").filter({ hasText: orderId })).toContainText("On hold");
    await expectNoSeriousViolations(page);
  });
});
