import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { signInAsTestAdmin, signInAsTestMember, signInAsTestSeller } from "./helpers/auth";

// Fixer Market cart and checkout (SP-M3a-2). Preview only, never production.
// AUTHORED, NOT RUN: it needs a Preview URL with checkout open.
//
// Needs, on the Preview site: the seeded test data (scripts/seed-test-db.cjs), market.enabled and
// market.checkoutEnabled on, Stripe mode "simulated", and seller 1 set up (agreement signed and
// simulated Stripe setup finished, as in market-seller-onboarding.spec.ts).
// Set TEST_MARKET_CHECKOUT=on once that's true. With it off (the default) only the
// "checkout is off" check runs.
// Each run saves one unpaid test order for the test member and holds one candle for about 31 minutes.
// Run scoped:
//   npx playwright test tests/e2e/market-checkout.spec.ts
const ON = (process.env.TEST_MARKET_CHECKOUT ?? "off").toLowerCase() === "on";
const GOODS = { title: "Preview Beeswax Candle", path: "/market/l/preview-beeswax-candle" };

async function addCandle(page: Page) {
  await page.goto(GOODS.path);
  await page.getByRole("button", { name: "Add to cart" }).click();
  await expect(page.getByText("Added to your cart.")).toBeVisible();
}

test.describe("checkout off", () => {
  test.skip(ON, "Checkout is on.");

  test("the cart, checkout and their APIs are a 404", async ({ page }) => {
    for (const path of ["/market/cart", "/market/checkout"]) expect((await page.goto(path))?.status(), path).toBe(404);
    for (const path of ["/api/market/cart/quote", "/api/market/checkout/session"]) expect((await page.request.post(path, { data: {} })).status(), path).toBe(404);
  });
});

test.describe("checkout on", () => {
  test.skip(!ON, "Open checkout in Preview and set TEST_MARKET_CHECKOUT=on.");

  test("a signed-out visitor can fill a cart, and is asked to sign in to check out", async ({ page }) => {
    await addCandle(page);
    await page.getByRole("link", { name: "View cart (1)" }).click();
    await expect(page.getByRole("link", { name: GOODS.title })).toBeVisible();
    await expect(page.getByText("$24.00")).toBeVisible(); // $18.00 and $6.00 shipping
    await page.getByLabel(/^Quantity/).selectOption("5");
    await expect(page.getByText("$90.00").first()).toBeVisible();
    await expect(page.getByText("Free", { exact: true })).toBeVisible(); // over $75.00
    await page.reload();
    await expect(page.getByLabel(/^Quantity/)).toHaveValue("5");
    await page.getByRole("link", { name: "Go to checkout" }).click();
    await expect(page).toHaveURL(/\/signin\?callbackUrl=/);
    expect((await page.request.post("/api/market/checkout/session", { data: {} })).status()).toBe(401);
  });

  test("a buyer agrees to the terms and reaches the payment step", async ({ page }) => {
    await signInAsTestMember(page);
    await addCandle(page);
    await page.goto("/market/checkout");
    const pay = page.getByRole("button", { name: "Continue to payment" });
    await expect(page.getByText("$24.00")).toBeVisible();
    await expect(pay).toBeDisabled();
    await page.getByRole("checkbox", { name: /buyer terms/ }).check();
    await page.getByLabel("Promo code (optional)").fill("NOT-A-REAL-CODE");
    await expect(pay).toBeDisabled();
    await page.getByRole("button", { name: "Apply" }).click();
    await expect(page.getByText("This promo code is invalid or has expired.")).toBeVisible();
    await expect(pay).toBeDisabled();
    await page.getByLabel("Promo code (optional)").fill("");
    await page.getByRole("button", { name: "Remove" }).click();
    await expect(pay).toBeEnabled();
    await pay.click();
    await expect(page).toHaveURL(/\/account\/market-orders\/[^/?]+\?checkout=success/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Your test order is ready to pay");
  });

  test("a seller can't buy from their own shop", async ({ page }) => {
    await signInAsTestSeller(page);
    await addCandle(page);
    await page.goto("/market/cart");
    await expect(page.getByText("This comes from your own shop, so you can't buy it.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Go to checkout" })).toBeDisabled();
  });

  test("an admin can release overdue stock", async ({ page }) => {
    await signInAsTestAdmin(page);
    await page.goto("/admin/market");
    await page.getByRole("button", { name: "Release overdue holds" }).click();
    await expect(page.getByText(/Nothing is overdue|stock is back|on hold\./)).toBeVisible();
  });

  test("the cart and checkout pages pass an accessibility scan", async ({ page }) => {
    await signInAsTestMember(page);
    await addCandle(page);
    for (const path of ["/market/cart", "/market/checkout"]) {
      await page.goto(path);
      await expect(page.getByText("Total before tax")).toBeVisible();
      const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).include("main").analyze();
      expect(violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => path + ": " + v.id)).toEqual([]);
    }
  });
});
