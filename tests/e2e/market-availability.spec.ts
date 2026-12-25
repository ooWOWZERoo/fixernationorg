import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { signInAsTestMember, signInAsTestSeller } from "./helpers/auth";

// Fixer Market seller hours and open slots (SP-M4a). Preview only, never production.
// AUTHORED, NOT RUN: it needs a Preview URL with the marketplace on.
//
// This spec WRITES to the Preview test database: it adds Sunday hours and one day off for seller 1,
// then removes both. If a run stops halfway, delete them on the Availability page before the next one.
//
// Needs, on the Preview site: market.enabled on, and seller 1 active with no Sunday hours before 2 AM.
// Set TEST_MARKET_FLAG=on once that's true. Set TEST_BOOKING_FLAG=on when market.bookingEnabled is on too.
// Run scoped:
//   npx playwright test tests/e2e/market-availability.spec.ts
const ON = (process.env.TEST_MARKET_FLAG ?? "off").toLowerCase() === "on";
const BOOKING = ON && (process.env.TEST_BOOKING_FLAG ?? "off").toLowerCase() === "on";
const PAGE = "/account/seller/availability";
const API = "/api/market/seller/availability";
const SERVICE = "fno-preview-market-listing-service";
const slots = (id: string, query = "") => "/api/market/listings/" + encodeURIComponent(id) + "/slots" + query;

test.describe("marketplace off", () => {
  test.skip(ON, "The marketplace is on.");
  test("the page and the APIs are a 404", async ({ page }) => {
    await signInAsTestSeller(page);
    expect((await page.goto(PAGE))?.status()).toBe(404);
    expect((await page.request.get(API)).status()).toBe(404);
    expect((await page.request.get(slots(SERVICE))).status()).toBe(404);
  });
});

test.describe("marketplace on", () => {
  test.skip(!ON, "Turn the marketplace on in Preview and set TEST_MARKET_FLAG=on.");

  test("someone on no seller team gets a 404", async ({ page }) => {
    await signInAsTestMember(page);
    expect((await page.goto(PAGE))?.status()).toBe(404);
    expect((await page.request.get(API)).status()).toBe(404);
    expect((await page.request.post(API + "/rules", { data: { weekday: 0, startMinute: 0, endMinute: 60 } })).status()).toBe(404);
  });

  test("a seller adds hours, can't overlap them, takes a day off, and removes both", async ({ page }) => {
    await signInAsTestSeller(page);
    await page.goto(PAGE);
    await expect(page.getByTestId("seller-zone")).toContainText("All times are in");
    const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).include("main").analyze();
    expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id)).toEqual([]);

    const add = page.getByRole("form", { name: "Add hours" });
    await add.getByLabel("Day").selectOption({ label: "Sunday" });
    await add.getByLabel("From").fill("00:15");
    await add.getByLabel("To").fill("01:45");
    await add.getByRole("button", { name: "Add hours" }).click();
    const sunday = page.getByTestId("day-0");
    await expect(sunday).toContainText("12:15 AM to 1:45 AM");

    await add.getByLabel("Day").selectOption({ label: "Sunday" });
    await add.getByLabel("From").fill("01:00");
    await add.getByLabel("To").fill("02:00");
    await add.getByRole("button", { name: "Add hours" }).click();
    await expect(add.getByText(/overlap with 12:15 AM to 1:45 AM on Sunday/)).toBeVisible();

    const day = page.getByRole("form", { name: "Change one day" });
    const date = new Date().getUTCFullYear() + 1 + "-12-24";
    await day.getByLabel("Date").fill(date);
    await day.getByRole("button", { name: "Save this day" }).click();
    const changed = page.getByRole("listitem").filter({ hasText: "December 24" });
    await expect(changed).toContainText("Closed all day");

    await changed.getByRole("button", { name: /^Remove/ }).click();
    await changed.getByRole("button", { name: "Yes" }).click();
    await expect(changed).toHaveCount(0);
    await sunday.getByRole("button", { name: "Delete Sunday, 12:15 AM to 1:45 AM" }).click();
    await sunday.getByRole("button", { name: "Yes" }).click();
    await expect(sunday).not.toContainText("12:15 AM");
  });

  test("open slots are a 404 while booking is off", async ({ page }) => {
    test.skip(BOOKING, "Booking is on.");
    expect((await page.request.get(slots(SERVICE))).status()).toBe(404);
  });

  test("open slots answer with times and a zone, and nothing else", async ({ page }) => {
    test.skip(!BOOKING, "Turn booking on in Preview and set TEST_BOOKING_FLAG=on.");
    const r = await page.request.get(slots(SERVICE));
    expect(r.status()).toBe(200);
    const body = await r.json();
    expect(Object.keys(body).sort()).toEqual(["more", "slots", "timezone"]);
    for (const s of body.slots) expect(Object.keys(s).sort()).toEqual(["endAt", "startAt"]);
    expect((await page.request.get(slots(SERVICE, "?from=2027-01-01&to=2027-12-31"))).status()).toBe(400);
    expect((await page.request.get(slots("nope"))).status()).toBe(404);
  });
});
