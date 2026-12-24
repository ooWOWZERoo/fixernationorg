import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { signInAsTestAdmin, signInAsTestMember, signInAsTestSeller } from "./helpers/auth";

// Fixer Market seller onboarding (SP-M1c). Preview only, never production.
//
// This spec WRITES to the Preview test database: seller 1 signs the seeded test
// agreement and runs simulated Stripe setup. Both can be repeated safely, so a
// second run finds them already done and checks the finished state instead.
//
// Needs, on the Preview site: market.enabled on and market.stripeMode simulated.
// Set TEST_MARKET_FLAG=on once that's true. With it off (the default) only the
// "marketplace is off" checks run.
//   TEST_SELLER1_EMAIL     seller1@fixernation-preview.test
//   TEST_SELLER1_PASSWORD  the Preview seed password
//   TEST_MEMBER_*, TEST_ADMIN_* as in the other specs
// Run scoped:
//   npx playwright test tests/e2e/market-seller-onboarding.spec.ts
const ON = (process.env.TEST_MARKET_FLAG ?? "off").toLowerCase() === "on";
const SELLER_NAME = process.env.TEST_MARKET_SELLER_NAME ?? "Preview Seller One";
const PAGES = ["/account/seller", "/account/seller/agreement", "/account/seller/connect/return", "/account/seller/connect/refresh"];
const start = (page: Page, query = "") => page.request.post("/api/market/seller/connect/start" + query, { data: {} });

test.describe("marketplace off", () => {
  test.skip(ON, "The marketplace is on.");

  test("a seller gets a 404 everywhere and no Seller link", async ({ page }) => {
    await signInAsTestSeller(page);
    for (const path of PAGES) expect((await page.goto(path))?.status(), path).toBe(404);
    expect((await start(page)).status()).toBe(404);
    expect((await page.request.get("/api/market/seller/connect/status")).status()).toBe(404);
    expect((await page.request.get("/api/market/seller/agreement")).status()).toBe(404);
    const nav = page.waitForResponse("**/api/account/seller-nav");
    await page.goto("/account");
    expect(await (await nav).json()).toEqual({ show: false });
    await expect(page.locator('a[href="/account/seller"]')).toHaveCount(0);
  });
});

test.describe("marketplace on: access", () => {
  test.skip(!ON, "Turn the marketplace on in Preview and set TEST_MARKET_FLAG=on.");

  test("someone on no seller team gets a 404 and no Seller link", async ({ page }) => {
    await signInAsTestMember(page);
    for (const path of PAGES) expect((await page.goto(path))?.status(), path).toBe(404);
    expect((await start(page)).status()).toBe(404);
    expect((await page.request.get("/api/market/seller/connect/status")).status()).toBe(404);
    expect((await page.request.get("/api/market/seller/agreement")).status()).toBe(404);
    const nav = page.waitForResponse("**/api/account/seller-nav");
    await page.goto("/account");
    expect(await (await nav).json()).toEqual({ show: false });
    await expect(page.locator('a[href="/account/seller"]')).toHaveCount(0);
  });

  test("someone not signed in is sent to sign in, and the APIs refuse", async ({ page }) => {
    await page.goto("/account/seller");
    await expect(page).toHaveURL(/\/signin\?callbackUrl=/);
    expect((await start(page)).status()).toBe(401);
  });

  test("a seller can't reach another seller by id", async ({ page }) => {
    await signInAsTestSeller(page);
    const other = "?sellerId=fno-preview-market-seller2";
    expect((await page.goto("/account/seller" + other))?.status()).toBe(404);
    expect((await start(page, other)).status()).toBe(404);
    expect((await page.request.get("/api/market/seller/connect/status" + other)).status()).toBe(404);
  });
});

test.describe.serial("marketplace on: seller onboarding", () => {
  test.skip(!ON, "Turn the marketplace on in Preview and set TEST_MARKET_FLAG=on.");

  test("the account menu links to the seller home", async ({ page }) => {
    await signInAsTestSeller(page);
    await page.goto("/account");
    await page.getByRole("navigation", { name: "Account sections" }).getByRole("button", { name: "Seller", exact: true }).click();
    await page.getByRole("link", { name: "Seller home" }).click();
    await expect(page.getByRole("heading", { level: 1, name: SELLER_NAME })).toBeVisible();
    await expect(page.getByRole("list", { name: "Setup steps" })).toBeVisible();
  });

  test("the server refuses a signature without the box, or for text that isn't current", async ({ page }) => {
    await signInAsTestSeller(page);
    const { document } = await (await page.request.get("/api/market/seller/agreement")).json();
    const data = { documentId: document.id, bodyHash: document.bodyHash, typedName: "Preview Seller One" };
    expect((await page.request.post("/api/market/seller/agreement", { data: { ...data, agreed: false } })).status()).toBe(400);
    expect((await page.request.post("/api/market/seller/agreement", { data: { ...data, agreed: true, bodyHash: "0".repeat(64) } })).status()).toBe(409);
  });

  test("the seller reads the draft-labelled agreement and signs it", async ({ page }) => {
    await signInAsTestSeller(page);
    await page.goto("/account/seller/agreement");
    await expect(page.getByTestId("draft-badge")).toContainText("DRAFT, not counsel reviewed");
    await expect(page.getByRole("region", { name: "Agreement text" })).toContainText("DRAFT, not counsel reviewed");
    const sign = page.getByRole("button", { name: "Sign the agreement" });
    if (await sign.isVisible()) {
      await expect(sign).toBeDisabled();
      await page.getByLabel("Your full name").fill("Preview Seller One");
      await expect(sign).toBeDisabled();
      await page.getByRole("checkbox").check();
      await sign.click();
    }
    await expect(page.getByText(/You signed version \d+/)).toBeVisible();
  });

  test("the seller runs simulated Stripe setup, badged as simulated", async ({ page }) => {
    await signInAsTestSeller(page);
    await page.goto("/account/seller");
    const run = page.getByRole("button", { name: "Run simulated Stripe setup" });
    if (await run.isVisible()) {
      await run.click();
      await expect(page).toHaveURL(/\/account\/seller\/connect\/return/);
      await expect(page.getByTestId("connect-status")).toContainText(/Ready for payouts/);
      await expect(page.getByTestId("connect-status")).toContainText(/simulated/i);
      await page.getByRole("link", { name: "Go to seller home" }).click();
    }
    await expect(page.getByTestId("connect-status")).toContainText(/Ready for payouts/);
    await expect(page.getByTestId("connect-status")).toContainText(/simulated/i);
    await expect(page.getByRole("heading", { name: "You're ready to list" })).toBeVisible();

    await page.getByRole("button", { name: "Check again" }).click();
    await expect(page.getByText("Checked with Stripe.")).toBeVisible();
  });

  test("an admin sees the Connect block and can refresh it", async ({ page }) => {
    await signInAsTestAdmin(page);
    await page.goto("/admin/market/sellers/fno-preview-market-seller1");
    const block = page.getByRole("region", { name: "Stripe Connect" });
    await expect(block).toContainText(/simulated/i);
    await expect(block).toContainText("acct_sim_");
    await block.getByRole("button", { name: "Refresh from Stripe" }).click();
    await expect(block.getByText("Checked with Stripe.")).toBeVisible();
    await expect(page.getByRole("list", { name: "Seller history" })).toContainText("Stripe status checked by an admin");
  });

  test("a member can't use the admin refresh", async ({ page }) => {
    await signInAsTestMember(page);
    const res = await page.request.post("/api/admin/market/sellers/fno-preview-market-seller1/connect-refresh", { data: {} });
    expect(res.status()).toBe(403);
  });

  test("seller pages have no serious accessibility violations", async ({ page }) => {
    await signInAsTestSeller(page);
    for (const path of PAGES) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).include("main").analyze();
      const serious = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
      expect(serious.map((v) => `${path}: ${v.id}`), path).toEqual([]);
    }
  });
});
