import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { signInAsTestMember, signInAsTestSeller } from "./helpers/auth";

// Booking a service and paying its deposit (SP-M4b). Preview only, never production.
// AUTHORED, NOT RUN: it needs a Preview URL with booking open.
//
// Needs, on the Preview site: market.enabled, market.checkoutEnabled and market.bookingEnabled on, Stripe mode
// "simulated", and an approved service whose seller has hours, a deposit above 0%, and Pennsylvania in its area.
// Set TEST_MARKET_BOOKING_SLUG to that service once it's there. Without it only the "booking is off" check runs.
// Each run books one hour for the test member.
//   npx playwright test tests/e2e/market-bookings.spec.ts
const SLUG = process.env.TEST_MARKET_BOOKING_SLUG;

test.describe("booking off", () => {
  test.skip(!!SLUG, "Booking is on.");

  test("the booking API is a 404", async ({ page }) => {
    expect((await page.request.post("/api/market/checkout/booking", { data: {} })).status()).toBe(404);
  });
});

test.describe("booking on", () => {
  test.skip(!SLUG, "Open booking in Preview and set TEST_MARKET_BOOKING_SLUG.");

  test("a visitor sees open times and is asked to sign in", async ({ page }) => {
    await page.goto("/market/l/" + SLUG);
    await page.getByTestId("book-button").click();
    await expect(page.getByLabel("Day")).toBeVisible();
    await expect(page.getByRole("link", { name: "Sign in to book" })).toBeVisible();
    expect((await page.request.post("/api/market/checkout/booking", { data: {} })).status()).toBe(401);
  });

  test("a buyer books, pays the test deposit, and both sides see it", async ({ page, browser }) => {
    await signInAsTestMember(page);
    await page.goto("/market/l/" + SLUG);
    await page.getByTestId("book-button").click();
    await page.getByRole("radio").first().check({ force: true });
    await page.getByLabel("Street address").fill("1 Test Street");
    await page.getByLabel("City").fill("Carlisle");
    await page.getByLabel("State").selectOption("PA");
    await page.getByLabel("ZIP").fill("17013");
    const pay = page.getByRole("button", { name: "Continue to payment" });
    await expect(pay).toBeDisabled();
    await page.getByRole("checkbox", { name: /buyer terms/ }).check();
    const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).include("main").analyze();
    expect(violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id)).toEqual([]);
    await pay.click();
    await expect(page).toHaveURL(/\/account\/bookings\/[^/?]+/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Your test booking is ready to pay");
    await page.getByRole("button", { name: /pay/i }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("You're booked");
    const when = (await page.getByTestId("booking-when").textContent())!;
    await page.goto("/account/bookings");
    await expect(page.getByTestId("market-booking").filter({ hasText: when }).first()).toBeVisible();

    const seller = await browser.newPage();
    await signInAsTestSeller(seller);
    await seller.goto("/account/seller/bookings");
    await expect(seller.getByTestId("seller-booking").filter({ hasText: when }).first()).toContainText("1 Test Street");
    await seller.close();
  });
});
