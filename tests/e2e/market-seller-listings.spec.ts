import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { signInAsTestMember, signInAsTestSeller } from "./helpers/auth";

// Fixer Market seller listings (SP-M2b). Preview only, never production.
// AUTHORED, NOT RUN: it needs a Preview URL with the marketplace on.
//
// This spec WRITES to the Preview test database: it makes a shipping profile, a
// goods listing and a service listing for seller 1 and submits both. Each run
// uses new titles, so it can be repeated. Nothing is sent to a real person.
//
// Needs, on the Preview site: market.enabled on, market.stripeMode simulated,
// and seller 1 already through setup (agreement signed, simulated Stripe done).
// Run market-seller-onboarding.spec.ts first if it isn't.
// Set TEST_MARKET_FLAG=on once that's true. With it off (the default) only the
// "marketplace is off" checks run.
//   TEST_SELLER1_EMAIL / TEST_SELLER1_PASSWORD, TEST_MEMBER_* as in the other specs
// Run scoped:
//   npx playwright test tests/e2e/market-seller-listings.spec.ts
const ON = (process.env.TEST_MARKET_FLAG ?? "off").toLowerCase() === "on";
const PAGES = ["/account/seller/listings", "/account/seller/listings/new", "/account/seller/shipping", "/account/seller/listings/anything"];
const OTHER_SELLERS_LISTING = "fno-preview-market-listing-service";
const run = Date.now().toString(36);
const GOODS_TITLE = "E2E candle " + run;
const SERVICE_TITLE = "E2E repair visit " + run;
const SHIPPING_NAME = "E2E shipping " + run;
const CLOUD = "https://res.cloudinary.com/demo/image/upload/sample.jpg";

test.describe("marketplace off", () => {
  test.skip(ON, "The marketplace is on.");

  test("listing pages and APIs are a 404", async ({ page }) => {
    await signInAsTestSeller(page);
    for (const path of PAGES) expect((await page.goto(path))?.status(), path).toBe(404);
    expect((await page.request.get("/api/market/seller/listings")).status()).toBe(404);
    expect((await page.request.post("/api/market/seller/listings", { data: {} })).status()).toBe(404);
    expect((await page.request.get("/api/market/seller/shipping")).status()).toBe(404);
  });
});

test.describe("marketplace on: access", () => {
  test.skip(!ON, "Turn the marketplace on in Preview and set TEST_MARKET_FLAG=on.");

  test("someone on no seller team gets a 404 on pages and APIs", async ({ page }) => {
    await signInAsTestMember(page);
    for (const path of PAGES) expect((await page.goto(path))?.status(), path).toBe(404);
    expect((await page.request.get("/api/market/seller/listings")).status()).toBe(404);
    expect((await page.request.post("/api/market/seller/listings", { data: {} })).status()).toBe(404);
    expect((await page.request.get("/api/market/seller/shipping")).status()).toBe(404);
    expect((await page.request.get("/api/market/seller/territories?q=car")).status()).toBe(404);
  });

  test("someone not signed in is sent to sign in, and the APIs refuse", async ({ page }) => {
    await page.goto("/account/seller/listings");
    await expect(page).toHaveURL(/\/signin\?callbackUrl=/);
    expect((await page.request.get("/api/market/seller/listings")).status()).toBe(401);
    expect((await page.request.post("/api/market/seller/listings", { data: {} })).status()).toBe(401);
  });

  test("a seller can't open, change, submit or delete another seller's listing", async ({ page }) => {
    await signInAsTestSeller(page);
    const id = encodeURIComponent(OTHER_SELLERS_LISTING);
    expect((await page.goto("/account/seller/listings/" + id))?.status()).toBe(404);
    expect((await page.request.get("/api/market/seller/listings/" + id)).status()).toBe(404);
    const valid = { type: "GOODS_DIGITAL", title: "Not mine", description: "x", categoryId: "x", taxCode: null, priceCents: 500, handlingDays: null, shippingProfileId: null, variants: [], media: [], service: null };
    expect((await page.request.patch("/api/market/seller/listings/" + id, { data: valid })).status()).toBe(404);
    expect((await page.request.patch("/api/market/seller/listings/" + id + "/variants/anything", { data: { stockQty: 1 } })).status()).toBe(404);
    expect((await page.request.post("/api/market/seller/listings/" + id + "/submit", { data: {} })).status()).toBe(404);
    expect((await page.request.post("/api/market/seller/listings/" + id + "/unpublish", { data: {} })).status()).toBe(404);
    expect((await page.request.delete("/api/market/seller/listings/" + id)).status()).toBe(404);
    expect((await page.request.put("/api/market/seller/listings/" + id + "/territories", { data: { territoryIds: [] } })).status()).toBe(404);
    // Choosing the other seller's account in the URL is refused too.
    expect((await page.request.get("/api/market/seller/listings?sellerId=fno-preview-market-seller2")).status()).toBe(404);
    expect((await page.goto("/account/seller/listings?sellerId=fno-preview-market-seller2"))?.status()).toBe(404);
  });

  test("the server ignores fields a seller must not set", async ({ page }) => {
    await signInAsTestSeller(page);
    const body = { type: "GOODS_DIGITAL", title: "x", description: "x", categoryId: "x", priceCents: 500 };
    for (const extra of [{ status: "APPROVED" }, { sellerId: "fno-preview-market-seller2" }, { slug: "mine" }, { reviewedBy: "me" }]) {
      expect((await page.request.post("/api/market/seller/listings", { data: { ...body, ...extra } })).status(), JSON.stringify(extra)).toBe(400);
    }
    expect((await page.request.post("/api/market/seller/listings", { data: { ...body, priceCents: 99 } })).status()).toBe(400);
  });
});

async function pickCategory(page: Page, name: string) {
  await page.getByLabel("Category", { exact: true }).selectOption({ label: name });
}

test.describe.serial("marketplace on: managing listings", () => {
  test.skip(!ON, "Turn the marketplace on in Preview and set TEST_MARKET_FLAG=on.");

  test("the seller menu links to listings and shipping", async ({ page }) => {
    await signInAsTestSeller(page);
    await page.goto("/account/seller");
    await page.getByRole("link", { name: "Add listings" }).or(page.getByRole("link", { name: "See your listings" })).click();
    await expect(page.getByRole("heading", { level: 1, name: "Your listings" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Shipping profiles" })).toBeVisible();
  });

  test("the seller adds a shipping profile and it shows in the list", async ({ page }) => {
    await signInAsTestSeller(page);
    await page.goto("/account/seller/shipping");
    const form = page.getByRole("form", { name: "New shipping profile" });
    await form.getByLabel("Name").fill(SHIPPING_NAME);
    await form.getByLabel("Shipping price (USD)").fill("6.00");
    await form.getByLabel("Free shipping over (USD)").fill("75");
    await form.getByLabel("Days to pack and send").fill("2");
    await form.getByLabel("Ship from ZIP code").fill("17013");
    await form.getByRole("button", { name: "Add profile" }).click();
    await expect(page.getByRole("heading", { name: SHIPPING_NAME })).toBeVisible();
    await expect(page.getByText("$6.00 flat rate, free over $75.00")).toBeVisible();
  });

  test("bad shipping input is explained, not saved", async ({ page }) => {
    await signInAsTestSeller(page);
    await page.goto("/account/seller/shipping");
    const form = page.getByRole("form", { name: "New shipping profile" });
    await form.getByLabel("Name").fill("Bad ZIP");
    await form.getByLabel("Days to pack and send").fill("2");
    await form.getByLabel("Ship from ZIP code").fill("abc");
    await form.getByRole("button", { name: "Add profile" }).click();
    await expect(page.getByRole("alert")).toContainText(/ZIP/);
    await expect(page.getByRole("heading", { name: "Bad ZIP" })).toHaveCount(0);
  });

  test("the seller creates a goods listing as a draft", async ({ page }) => {
    await signInAsTestSeller(page);
    await page.goto("/account/seller/listings/new");
    await page.getByLabel("Title", { exact: true }).fill(GOODS_TITLE);
    await page.getByLabel("Description").fill("Hand-poured test candle for the Preview site.");
    await pickCategory(page, "Preview Home Goods");
    await page.getByLabel("Price (USD)", { exact: true }).fill("18.00");
    await page.getByLabel("Option name").first().fill("Small");
    await page.getByLabel("Stock").first().fill("12");
    await page.getByLabel("Shipping profile").selectOption({ label: SHIPPING_NAME });
    await page.getByLabel("Days to pack and send").fill("2");
    await page.getByLabel("Do you take returns?").selectOption({ label: "Yes, I take returns" });
    await page.getByLabel("Days to return it, counted from delivery").fill("14");
    await page.getByLabel("Who pays for return shipping?").selectOption({ label: "The buyer" });

    // A picture from anywhere but the allowed host is refused, and the page says which host is.
    await expect(page.getByTestId("media-help")).toContainText("res.cloudinary.com");
    await page.getByRole("button", { name: "Add a picture" }).click();
    await page.getByLabel("Link", { exact: false }).first().fill("https://example.com/candle.jpg");
    await page.getByRole("button", { name: "Save draft" }).click();
    await expect(page.getByRole("alert")).toContainText(/res\.cloudinary\.com/);
    await page.getByLabel("Link", { exact: false }).first().fill(CLOUD);

    await page.getByRole("button", { name: "Save draft" }).click();
    await expect(page).toHaveURL(/\/account\/seller\/listings\/[^/?]+\?.*created=1/);
    await expect(page.getByRole("heading", { level: 1, name: GOODS_TITLE })).toBeVisible();
    await expect(page.getByText("Draft saved.")).toBeVisible();
    await expect(page.getByTestId("listing-status")).toContainText("Draft");
  });

  test("a price typed with a comma for a decimal is refused, not read as a bigger number", async ({ page }) => {
    await signInAsTestSeller(page);
    await page.goto("/account/seller/listings");
    await page.getByRole("link", { name: GOODS_TITLE }).click();
    await page.getByLabel("Price (USD)", { exact: true }).fill("12,5");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByRole("alert")).toContainText(/price/i);
  });

  test("the draft is ready, and sending it puts it in review", async ({ page }) => {
    await signInAsTestSeller(page);
    await page.goto("/account/seller/listings");
    await page.getByRole("link", { name: GOODS_TITLE }).click();
    await expect(page.getByRole("heading", { name: "Ready to send" }), "Seller 1 needs the agreement signed and simulated Stripe done first.").toBeVisible();
    await page.getByRole("button", { name: "Send for review" }).click();
    await expect(page.getByTestId("listing-status")).toContainText("In review");
    await expect(page.getByText("This listing is waiting for review, so it can't be changed right now.")).toBeVisible();
  });

  test("a listing in review refuses changes from the server too", async ({ page }) => {
    await signInAsTestSeller(page);
    await page.goto("/account/seller/listings");
    await page.getByRole("link", { name: GOODS_TITLE }).click();
    const id = page.url().split("/listings/")[1].split("?")[0];
    const current = await (await page.request.get("/api/market/seller/listings/" + id)).json();
    expect(current.listing.status).toBe("PENDING_REVIEW");
    const l = current.listing;
    const patch = await page.request.patch("/api/market/seller/listings/" + id, {
      data: {
        type: l.type, title: l.title + " edited", description: l.description, categoryId: l.categoryId, taxCode: null, priceCents: l.priceCents,
        handlingDays: l.handlingDays, shippingProfileId: l.shippingProfileId, variants: [], media: [], service: null,
      },
    });
    expect(patch.status()).toBe(409);
    expect((await page.request.post("/api/market/seller/listings/" + id + "/submit", { data: {} })).status()).toBe(409);
    expect((await page.request.post("/api/market/seller/listings/" + id + "/unpublish", { data: {} })).status()).toBe(409);
    expect((await page.request.delete("/api/market/seller/listings/" + id)).status()).toBe(409);
  });

  test("the seller creates a service listing, and it can't be sent without a place", async ({ page }) => {
    await signInAsTestSeller(page);
    await page.goto("/account/seller/listings/new");
    await page.getByLabel("What are you selling?").selectOption({ label: "A service you do for someone" });
    await page.getByLabel("Title", { exact: true }).fill(SERVICE_TITLE);
    await page.getByLabel("Description").fill("A test repair visit on the Preview site.");
    await pickCategory(page, "Preview Home Services");
    await page.getByLabel("Price of the service (USD)").fill("120");
    await expect(page.getByLabel("Stock")).toHaveCount(0);

    await page.getByRole("button", { name: "Save draft" }).click();
    await expect(page.getByRole("alert")).toContainText(/minutes/);
    await page.getByLabel("How long it takes (minutes)").fill("90");
    await page.getByLabel("Deposit (percent)").fill("25");
    await page.getByRole("button", { name: "Save draft" }).click();
    await expect(page.getByRole("heading", { level: 1, name: SERVICE_TITLE })).toBeVisible();

    await expect(page.getByRole("heading", { name: "Before you can send it" })).toBeVisible();
    await expect(page.getByTestId("listing-problems")).toContainText("Add at least one place");
    await page.getByRole("button", { name: "Send for review" }).click();
    await expect(page.getByRole("alert")).toContainText("isn't ready");
    await expect(page.getByTestId("listing-status")).toContainText("Draft");
  });

  test("adding a place clears the gate, and the service goes to review", async ({ page }) => {
    await signInAsTestSeller(page);
    await page.goto("/account/seller/listings");
    await page.getByRole("link", { name: SERVICE_TITLE }).click();
    const area = page.getByRole("region", { name: "Where you work" }).or(page.locator("section", { hasText: "Where you work" }));
    await area.getByLabel("Find a place").fill("Carlisle");
    await area.getByRole("button", { name: "Add" }).first().click();
    await expect(area.getByRole("list", { name: "Places you work" })).toContainText("Carlisle");
    await expect(page.getByRole("heading", { name: "Ready to send" })).toBeVisible();
    await page.getByRole("button", { name: "Send for review" }).click();
    await expect(page.getByTestId("listing-status")).toContainText("In review");
  });

  test("both new listings show in the list as in review, and the filter works", async ({ page }) => {
    await signInAsTestSeller(page);
    await page.goto("/account/seller/listings");
    for (const title of [GOODS_TITLE, SERVICE_TITLE]) {
      const row = page.getByRole("row", { name: new RegExp(title) });
      await expect(row).toContainText("In review");
    }
    await page.getByRole("button", { name: /In review/ }).click();
    await expect(page.getByRole("row", { name: new RegExp(GOODS_TITLE) })).toBeVisible();
    await page.getByRole("button", { name: /In review/ }).click();
  });

  test("the shipping profile in use can't be deleted", async ({ page }) => {
    await signInAsTestSeller(page);
    await page.goto("/account/seller/shipping");
    const card = page.getByRole("listitem").filter({ hasText: SHIPPING_NAME });
    await expect(card).toContainText("1 listing uses it");
    await card.getByRole("button", { name: "Delete" }).click();
    await card.getByRole("button", { name: "Yes, delete it" }).click();
    await expect(page.getByRole("alert")).toContainText(/listings still use|listing is using/i);
    await expect(page.getByRole("heading", { name: SHIPPING_NAME })).toBeVisible();
  });

  test("listing pages have no serious accessibility violations", async ({ page }) => {
    await signInAsTestSeller(page);
    for (const path of ["/account/seller/listings", "/account/seller/listings/new", "/account/seller/shipping"]) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).include("main").analyze();
      const serious = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
      expect(serious.map((v) => `${path}: ${v.id}`), path).toEqual([]);
    }
  });
});
