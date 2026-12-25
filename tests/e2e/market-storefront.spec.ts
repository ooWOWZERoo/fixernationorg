import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { signInAsTestSeller } from "./helpers/auth";

// Fixer Market public storefront (SP-M2d). Preview only, never production.
// AUTHORED, NOT RUN: it needs a Preview URL with the marketplace on.
//
// Reads the public pages and the search API. The one write: the "unapproved listing"
// test saves a draft for seller 1 (unique title each run, nothing is sent to anyone).
// It needs seller 1 to be set up as in market-seller-listings.spec.ts.
//
// Needs, on the Preview site: the seeded test data (scripts/seed-test-db.cjs), market.enabled on,
// and market.checkoutEnabled / market.bookingEnabled off (the default).
// Set TEST_MARKET_FLAG=on once that's true. With it off (the default) only the
// "marketplace is off" checks run.
//   TEST_SELLER1_EMAIL / TEST_SELLER1_PASSWORD as in the other market specs
// Run scoped:
//   npx playwright test tests/e2e/market-storefront.spec.ts
const ON = (process.env.TEST_MARKET_FLAG ?? "off").toLowerCase() === "on";
const GOODS = { title: "Preview Beeswax Candle", slug: "preview-beeswax-candle" };
const SERVICE = { title: "Preview Home Repair Visit", slug: "preview-home-repair-visit" };
const PAGES = ["/market", "/market/c/preview-home-goods", "/market/l/" + GOODS.slug, "/market/s/preview-seller1"];
const run = Date.now().toString(36);
const DRAFT_TITLE = "E2E storefront draft " + run;

test.describe("marketplace off", () => {
  test.skip(ON, "The marketplace is on.");

  test("every storefront page and the search API are a 404", async ({ page }) => {
    for (const path of PAGES) expect((await page.goto(path))?.status(), path).toBe(404);
    expect((await page.request.get("/api/market/search?q=candle")).status()).toBe(404);
    expect((await page.request.post("/api/market/search", { data: {} })).status()).toBe(404);
  });
});

test.describe("marketplace on: browsing", () => {
  test.skip(!ON, "Turn the marketplace on in Preview and set TEST_MARKET_FLAG=on.");

  test("the front page lists the approved pilot listings and the categories", async ({ page }) => {
    expect((await page.goto("/market"))?.status()).toBe(200);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByRole("link", { name: GOODS.title })).toBeVisible();
    await expect(page.getByRole("link", { name: SERVICE.title })).toBeVisible();
    await expect(page.getByRole("link", { name: "Preview Home Goods" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Preview Home Services" })).toBeVisible();
  });

  test("search finds a listing, says how many, and says so when nothing matches", async ({ page }) => {
    await page.goto("/market");
    await page.getByLabel("Search listings").fill("beeswax");
    await page.getByRole("button", { name: "Search" }).click();
    await expect(page).toHaveURL(/\/market\?.*q=beeswax/);
    await expect(page.getByRole("status")).toContainText('1 listing for "beeswax"');
    await expect(page.getByRole("link", { name: GOODS.title })).toBeVisible();
    await expect(page.getByRole("link", { name: SERVICE.title })).toHaveCount(0);

    await page.getByLabel("Search listings").fill("zzzznothing");
    await page.getByLabel("Show").selectOption("SERVICE");
    await page.getByRole("button", { name: "Search" }).click();
    await expect(page.getByRole("status")).toContainText("0 listings");
    await expect(page.getByText("No listings match that search.")).toBeVisible();
  });

  test("the filter works from the keyboard", async ({ page }) => {
    await page.goto("/market");
    await page.getByLabel("Search listings").focus();
    await page.keyboard.type("repair");
    await page.keyboard.press("Tab");
    await expect(page.getByLabel("Show")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Search" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("status")).toContainText('1 listing for "repair"');
  });

  test("a category page and a seller page show only their own listings", async ({ page }) => {
    await page.goto("/market/c/preview-home-goods");
    await expect(page.getByRole("heading", { level: 1, name: "Preview Home Goods" })).toBeVisible();
    await expect(page.getByRole("link", { name: GOODS.title })).toBeVisible();
    await expect(page.getByRole("link", { name: SERVICE.title })).toHaveCount(0);
    await page.goto("/market/s/preview-seller2");
    await expect(page.getByRole("heading", { level: 1, name: "Preview Seller Two" })).toBeVisible();
    await expect(page.getByRole("link", { name: SERVICE.title })).toBeVisible();
    await expect(page.getByRole("link", { name: GOODS.title })).toHaveCount(0);
  });

  test("unknown pages are a 404", async ({ page }) => {
    for (const path of ["/market/c/nope-nope", "/market/l/nope-nope", "/market/s/nope-nope"]) expect((await page.goto(path))?.status(), path).toBe(404);
  });

  test("the site header has no link to the market yet", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("header").getByRole("link", { name: /fixer market/i })).toHaveCount(0);
    await expect(page.locator('header a[href^="/market"]')).toHaveCount(0);
  });
});

test.describe("marketplace on: listing pages", () => {
  test.skip(!ON, "Turn the marketplace on in Preview and set TEST_MARKET_FLAG=on.");

  test("a goods listing shows its price, shipping and stock, with the buy button off", async ({ page }) => {
    expect((await page.goto("/market/l/" + GOODS.slug))?.status()).toBe(200);
    await expect(page.getByRole("heading", { level: 1, name: GOODS.title })).toBeVisible();
    await expect(page.getByText("$18.00").first()).toBeVisible();
    await expect(page.getByText("plus $6.00 shipping").first()).toBeVisible();
    await expect(page.getByText("In stock")).toBeVisible();
    const button = page.getByRole("button", { name: "Checkout opens soon" });
    await expect(button).toBeDisabled();
    await expect(page.getByRole("button", { name: /add to cart/i })).toHaveCount(0);
  });

  test("a service listing shows deposit, length and where it is offered, with the booking button off", async ({ page }) => {
    await page.goto("/market/l/" + SERVICE.slug);
    await expect(page.getByRole("heading", { level: 1, name: SERVICE.title })).toBeVisible();
    await expect(page.getByRole("button", { name: "Booking opens soon" })).toBeDisabled();
    await expect(page.getByText("25% deposit when you book").first()).toBeVisible();
    await expect(page.getByText("1 hr 30 min").first()).toBeVisible();
    await expect(page.getByText("Preview Carlisle, PA")).toBeVisible();
    await expect(page.getByText("Free to cancel up to 48 hours before the start")).toBeVisible();
  });

  test("pages stay out of search engines on Preview, and carry structured data and a canonical address", async ({ page }) => {
    const response = await page.goto("/market/l/" + GOODS.slug);
    expect(response?.headers()["x-robots-tag"]).toContain("noindex");
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex,nofollow");
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", new RegExp("/market/l/" + GOODS.slug + "$"));
    const ld = JSON.parse((await page.locator('script[type="application/ld+json"]').textContent()) ?? "{}");
    expect(ld["@type"]).toBe("Product");
    expect(ld.offers.price).toBe("18.00");
    await page.goto("/market/l/" + SERVICE.slug);
    expect(JSON.parse((await page.locator('script[type="application/ld+json"]').textContent()) ?? "{}")["@type"]).toBe("Service");
  });

  test("the page source never contains private fields", async ({ page }) => {
    for (const slug of [GOODS.slug, SERVICE.slug]) {
      const html = await (await page.request.get("/market/l/" + slug)).text();
      for (const secret of ["reservedQty", "stockQty", "stripeAccountId", "ownerUserId", "rejectionReason", "reviewedBy", "preview-seller1@", "@fixernation-preview.test"]) {
        expect(html, slug + " contains " + secret).not.toContain(secret);
      }
    }
  });

  test("the pages pass an accessibility scan", async ({ page }) => {
    for (const path of ["/market", "/market/c/preview-home-goods", "/market/l/" + GOODS.slug, "/market/l/" + SERVICE.slug, "/market/s/preview-seller1"]) {
      await page.goto(path);
      const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).include("main").analyze();
      const serious = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
      expect(serious.map((v) => `${path}: ${v.id}`), path).toEqual([]);
    }
  });
});

test.describe("marketplace on: the search API", () => {
  test.skip(!ON, "Turn the marketplace on in Preview and set TEST_MARKET_FLAG=on.");

  test("returns approved listings only, in the safe shape", async ({ request }) => {
    const r = await request.get("/api/market/search?q=preview");
    expect(r.status()).toBe(200);
    const body = await r.json();
    const slugs = body.listings.map((l: { slug: string }) => l.slug);
    expect(slugs).toEqual(expect.arrayContaining([GOODS.slug, SERVICE.slug]));
    expect(body.pageSize).toBeLessThanOrEqual(24);
    const text = JSON.stringify(body);
    for (const secret of ["reservedQty", "stockQty", "stripe", "email", "ownerUserId"]) expect(text).not.toContain(secret);
  });

  test("checks its input, ignores sort and page size, and takes GET only", async ({ request }) => {
    expect((await request.get("/api/market/search?q=" + "a".repeat(101))).status()).toBe(400);
    expect((await request.get("/api/market/search?page=0")).status()).toBe(400);
    expect((await request.get("/api/market/search?type=NOPE")).status()).toBe(400);
    const r = await request.get("/api/market/search?pageSize=500&sort=priceCents&orderBy=id");
    expect(r.status()).toBe(200);
    expect((await r.json()).pageSize).toBeLessThanOrEqual(24);
    expect((await request.post("/api/market/search", { data: {} })).status()).toBe(405);
    expect((await request.delete("/api/market/search")).status()).toBe(405);
  });

  test("a category or seller that does not exist finds nothing", async ({ request }) => {
    for (const q of ["category=nope-nope", "seller=nope-nope"]) {
      const body = await (await request.get("/api/market/search?" + q)).json();
      expect(body.total, q).toBe(0);
    }
  });
});

test.describe.serial("marketplace on: an unapproved listing", () => {
  test.skip(!ON, "Turn the marketplace on in Preview and set TEST_MARKET_FLAG=on.");

  test("a saved draft does not show in browse, search or the API", async ({ page, request }) => {
    await signInAsTestSeller(page);
    await page.goto("/account/seller/listings/new");
    await page.getByLabel("Title", { exact: true }).fill(DRAFT_TITLE);
    await page.getByLabel("Description").fill("Draft that must stay out of the public shop.");
    await page.getByLabel("Category", { exact: true }).selectOption({ label: "Preview Home Goods" });
    await page.getByLabel("Price (USD)", { exact: true }).fill("9.00");
    await page.getByRole("button", { name: "Save draft" }).click();
    await expect(page).toHaveURL(/created=1/);

    await page.goto("/market");
    await expect(page.getByRole("link", { name: DRAFT_TITLE })).toHaveCount(0);
    await page.goto("/market?q=" + encodeURIComponent(DRAFT_TITLE));
    await expect(page.getByRole("status")).toContainText("0 listings");
    await page.goto("/market/c/preview-home-goods");
    await expect(page.getByRole("link", { name: DRAFT_TITLE })).toHaveCount(0);
    const api = await (await request.get("/api/market/search?q=" + encodeURIComponent(DRAFT_TITLE))).json();
    expect(api.total).toBe(0);
    // Its address would be built from the title; it is still a 404 while the draft is not approved.
    const guess = DRAFT_TITLE.toLowerCase().replace(/[^a-z0-9]+/g, "-");
    expect((await page.goto("/market/l/" + guess))?.status()).toBe(404);
  });
});
