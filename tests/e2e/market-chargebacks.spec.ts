import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { signInAsTestAdmin, signInAsTestMember, signInAsTestProvider, signInAsTestSeller, signInAsTestSuperAdmin } from "./helpers/auth";

// Fixer Market bank disputes (SP-M5d). Preview only, never production.
// AUTHORED, NOT RUN: it needs a Preview URL with the simulated Stripe.
//
// Needs the same setup as market-orders.spec.ts, and the four dispute policies saved by a Super
// Admin under Marketplace, Policy, with the recommended values. Set TEST_MARKET_CHECKOUT=on and
// TEST_MARKET_CHARGEBACKS=on once that's true.
// Every run buys two candles with the test payment button and disputes both at a pretend bank. No
// money moves. The test seller gets a few emails.
// Run scoped:
//   npx playwright test tests/e2e/market-chargebacks.spec.ts
const on = (name: string) => (process.env[name] ?? "off").toLowerCase() === "on";
const ON = on("TEST_MARKET_CHECKOUT") && on("TEST_MARKET_CHARGEBACKS");
const API = "/api/admin/market/chargebacks";

async function expectNoSeriousViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).include("main").analyze();
  expect(violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => page.url() + ": " + v.id)).toEqual([]);
}

/** A paid test order. Returns the order id. */
async function paidOrder(page: Page): Promise<string> {
  await signInAsTestMember(page);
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

/** Disputes the order at the pretend bank and opens the dispute's page. Returns its path. */
async function disputed(page: Page, orderId: string): Promise<string> {
  await signInAsTestSuperAdmin(page);
  await page.goto("/admin/market/orders/" + orderId);
  await page.getByRole("button", { name: "Simulate a dispute" }).click();
  await page.getByTestId("order-disputes").getByRole("link").first().click();
  await expect(page).toHaveURL(/\/admin\/market\/chargebacks\/[^/?]+$/);
  return new URL(page.url()).pathname;
}

test("disputes are closed to everybody but admins", async ({ page }) => {
  expect((await page.request.get(API)).ok()).toBe(false);
  await signInAsTestProvider(page);
  expect((await page.request.get(API)).ok()).toBe(false);
  for (const path of ["/sync", "/none/allocate", "/none/evidence", "/none/submit", "/none/accept", "/none/simulate"]) expect((await page.request.post(API + path, { data: {} })).ok(), path).toBe(false);
  expect((await page.request.post("/api/admin/market/fraud-warnings/none", { data: { note: "It's fine" } })).ok()).toBe(false);
  expect((await page.goto("/account/seller/chargebacks/none"))?.status()).toBe(404);
});

test("an admin reads the queue but can't sync, submit or accept", async ({ page }) => {
  await signInAsTestAdmin(page);
  await page.goto("/admin/market/chargebacks");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Bank disputes");
  await expect(page.getByRole("button", { name: "Sync from Stripe" })).toHaveCount(0);
  await expectNoSeriousViolations(page);
  for (const path of ["/sync", "/none/submit", "/none/accept", "/none/allocate"]) expect((await page.request.post(API + path, { data: {} })).status(), path).toBe(403);
  expect((await page.request.get(API + "/none")).status()).toBe(404);
});

test.describe("a disputed order", () => {
  test.skip(!ON, "Open checkout and set the dispute policies in Preview, then set TEST_MARKET_CHECKOUT=on and TEST_MARKET_CHARGEBACKS=on.");
  test.describe.configure({ mode: "serial" });
  let orderId = "";
  let path = "";

  test("the buyer reads one sentence about it", async ({ page }) => {
    orderId = await paidOrder(page);
    path = await disputed(page, orderId);
    await signInAsTestMember(page);
    await page.goto("/account/market-orders/" + orderId);
    await expect(page.getByTestId("with-bank")).toHaveText("Your bank is reviewing this payment");
    await expect(page.locator("main")).not.toContainText(/dispute|chargeback/i);
  });

  test("the seller sees the reason, the amount and the deadline, and tells us what they know", async ({ page }) => {
    await signInAsTestSeller(page);
    await page.goto("/account/seller/chargebacks");
    await page.getByTestId("seller-chargeback").first().getByRole("link", { name: "Open" }).click();
    await expect(page.getByTestId("seller-chargeback-summary")).toContainText("The buyer says it never arrived");
    await expect(page.getByTestId("seller-due")).toBeVisible();
    await page.getByLabel("Tell us what happened with this order").fill("E2E: it was shipped the same day.");
    await page.getByRole("button", { name: "Send it to our team" }).click();
    await expect(page.getByText("Thanks. Our team has it")).toBeVisible();
    await expectNoSeriousViolations(page);
  });

  test("evidence is saved as a draft and sent once, and the bank decides for us", async ({ page }) => {
    await signInAsTestSuperAdmin(page);
    await page.goto(path);
    await expect(page.getByTestId("seller-answers")).toContainText("E2E: it was shipped the same day.");
    await page.getByRole("button", { name: "Fill in from the order" }).click();
    const story = page.getByLabel("What happened, in your own words");
    await expect(story).toHaveValue(/The buyer paid for the order/);
    await story.fill("E2E evidence. winning_evidence");
    await expect(page.getByRole("button", { name: "Send to the bank" })).toBeDisabled();
    await page.getByRole("button", { name: "Save draft" }).click();
    await expect(page.getByText(/The bank hasn't seen it/)).toBeVisible();
    await expect(page.getByTestId("chargeback-summary")).toContainText("Needs an answer");
    await expectNoSeriousViolations(page);
    await page.getByRole("button", { name: "Send to the bank" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText(/\$\d/);
    await expect(dialog).toContainText("can't be changed or taken back");
    await dialog.getByRole("button", { name: "Send to the bank" }).click();
    await expect(page.getByTestId("chargeback-summary")).toContainText("Won");
    expect((await page.request.post("/api" + path + "/submit", { data: { expectedCents: 1, version: 1 } })).status()).toBe(409);
  });

  test("accepting a loss names the amount, and it shows in the ledger", async ({ page }) => {
    path = await disputed(page, await paidOrder(page));
    await page.getByRole("button", { name: "Accept the loss" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("this can't be undone");
    await dialog.getByRole("button", { name: /^Accept the loss of \$\d/ }).click();
    await expect(page.getByTestId("chargeback-summary")).toContainText("Lost");
    await expect(page.getByTestId("chargeback-ledger").getByRole("row")).not.toHaveCount(1);
    await expect(page.getByTestId("accept-loss")).toHaveCount(0);
    await expectNoSeriousViolations(page);
  });
});
