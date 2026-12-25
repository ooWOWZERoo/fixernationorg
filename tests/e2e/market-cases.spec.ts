import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { signInAsTestMember, signInAsTestProvider, signInAsTestSeller } from "./helpers/auth";

// Fixer Market buyer cases (SP-M5b). Preview only, never production.
// AUTHORED, NOT RUN: it needs a Preview URL with checkout open.
//
// Needs the same setup as market-fulfilment.spec.ts, and the case policies saved by a Super Admin
// under Marketplace, Policy (cases.*, returns.* and protection.*). Set TEST_MARKET_CHECKOUT=on and
// TEST_MARKET_CASES=on once that's true.
// Every run buys one candle with the test payment button, opens one case on it (five a day is the
// limit for one buyer) and leaves that part's payout on hold. No money moves. The test buyer and
// the test seller each get a few emails.
// There's no sign-in helper for a second seller, so "another seller gets a 404" is covered by
// tests/unit/market-cases-db.test.mjs. Here the stranger is the test provider.
// Run scoped:
//   npx playwright test tests/e2e/market-cases.spec.ts
const on = (name: string) => (process.env[name] ?? "off").toLowerCase() === "on";
const ON = on("TEST_MARKET_CHECKOUT") && on("TEST_MARKET_CASES");

async function expectNoSeriousViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).include("main").analyze();
  expect(violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => page.url() + ": " + v.id)).toEqual([]);
}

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

test("cases are closed to people who aren't on them", async ({ page }) => {
  expect((await page.request.get("/api/market/cases")).ok()).toBe(false);
  expect((await page.request.post("/api/admin/market/cases/sweep")).ok()).toBe(false);
  await signInAsTestProvider(page);
  for (const path of ["/account/market-cases/not-a-case", "/account/seller/cases/not-a-case", "/account/market-cases/new?order=not-an-order"]) expect((await page.goto(path))?.status(), path).toBe(404);
  expect((await page.request.get("/api/market/cases/not-a-case")).status()).toBe(404);
  expect((await page.request.post("/api/market/cases/not-a-case/messages", { data: { body: "Hello" } })).status()).toBe(404);
  expect((await page.request.post("/api/market/seller/cases/not-a-case/respond", { data: { action: "ACCEPT_REFUND" } })).status()).toBe(404);
  expect((await page.request.post("/api/admin/market/cases/sweep")).ok()).toBe(false);
});

test.describe("cases on", () => {
  test.skip(!ON, "Open checkout and set the case policies in Preview, then set TEST_MARKET_CHECKOUT=on and TEST_MARKET_CASES=on.");
  test.describe.configure({ mode: "serial" });
  let orderId = "";
  let caseId = "";

  test("a buyer opens a case on something that arrived", async ({ page }) => {
    await signInAsTestMember(page);
    orderId = await paidOrder(page);
    await signInAsTestSeller(page);
    await page.goto("/account/seller/orders");
    await page.getByTestId("seller-order").first().getByRole("link").first().click();
    await expect(page).toHaveURL(/\/account\/seller\/orders\/[^/?]+$/);
    const partId = new URL(page.url()).pathname.split("/").pop()!;
    expect((await page.request.post("/api/market/seller/orders/" + partId + "/ship", { data: { carrier: "UPS", trackingNumber: "1Z999AA10123456784" } })).ok()).toBe(true);

    await signInAsTestMember(page);
    expect((await page.request.post("/api/market/orders/" + orderId + "/received", { data: { subOrderId: partId } })).ok()).toBe(true);
    await page.goto("/account/market-orders/" + orderId);
    await page.getByTestId("order-cases").getByRole("link", { name: "Return or report a problem" }).click();
    const form = page.getByTestId("new-case-form");
    await form.getByRole("radio", { name: /described/i }).check();
    await form.getByLabel("What happened?").fill("E2E case: the candle was cracked when it arrived.");
    await expectNoSeriousViolations(page);
    await form.getByRole("button", { name: "Send to the seller" }).click();
    await expect(page).toHaveURL(/\/account\/market-cases\/(?!new)[^/?]+$/);
    caseId = new URL(page.url()).pathname.split("/").pop()!;
    await expect(page.getByTestId("case-due")).toBeVisible();
    // The seller still has time, so there's nothing to escalate.
    await expect(page.getByRole("button", { name: "Ask our team to step in" })).toHaveCount(0);
    await expectNoSeriousViolations(page);
  });

  test("a stranger can't see it", async ({ page }) => {
    await signInAsTestProvider(page);
    expect((await page.goto("/account/market-cases/" + caseId))?.status()).toBe(404);
    expect((await page.goto("/account/seller/cases/" + caseId))?.status()).toBe(404);
    expect((await page.request.get("/api/market/cases/" + caseId)).status()).toBe(404);
  });

  test("the seller answers, once, and no refund goes out", async ({ page }) => {
    await signInAsTestSeller(page);
    await page.goto("/account/seller/cases/" + caseId);
    await expect(page.getByTestId("case-summary")).toContainText("Preview Beeswax Candle");
    await page.getByTestId("case-actions").getByRole("radio", { name: /Agree to the refund/ }).check();
    await expectNoSeriousViolations(page);
    await page.getByRole("button", { name: "Send answer" }).click();
    await expect(page.getByTestId("case-proposal")).toBeVisible();
    await expect(page.getByRole("button", { name: "Send answer" })).toHaveCount(0);
    expect((await page.request.post("/api/market/seller/cases/" + caseId + "/respond", { data: { action: "ACCEPT_REFUND" } })).status()).toBe(409);
  });

  test("the buyer sees the answer, writes back and asks our team to step in", async ({ page }) => {
    await signInAsTestMember(page);
    await page.goto("/account/market-cases/" + caseId);
    await expect(page.getByTestId("case-proposal")).toBeVisible();
    await page.getByLabel("Write a message").fill("Thanks for the quick answer.");
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(page.getByTestId("case-messages")).toContainText("Thanks for the quick answer.");
    await page.getByRole("button", { name: "Ask our team to step in" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Ask our team" }).click();
    await expect(page.getByRole("button", { name: "Ask our team to step in" })).toHaveCount(0);
  });
});
