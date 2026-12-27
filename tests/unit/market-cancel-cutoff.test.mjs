// The free cancellation time a buyer is shown has to be the one the cancel button uses, on the seller's clock.
import test from "node:test";
import assert from "node:assert/strict";
import { loadServer, loadTs } from "./_market-load.mjs";

const text = loadServer("src/lib/market/booking-text.ts", {});
const core = await loadTs("src/lib/market/booking-lifecycle-core.ts");
const form = loadServer("src/lib/market/listing-form.ts", {});
const store = loadServer("src/lib/market/storefront-core.ts", {});
const NY = "America/New_York";
const DAY = 24 * 3_600_000;

test("the time shown is the last moment the cancel code still calls free, through both clock changes", () => {
  for (const [startAt, timezone, cancelFreeHours, shown] of [
    // Clocks go forward on March 14, 2027 at 2 AM: 48 real hours before 10 AM on the 15th is 9 AM on the 13th.
    ["2027-03-15T14:00:00Z", NY, 48, "Saturday, March 13, 2027 at 9:00 AM, Eastern Time"],
    // Clocks go back on November 7, 2027: 48 real hours before 10 AM on the 8th is 11 AM on the 6th.
    ["2027-11-08T15:00:00Z", NY, 48, "Saturday, November 6, 2027 at 11:00 AM, Eastern Time"],
    ["2027-06-10T14:00:00Z", NY, 48, "Tuesday, June 8, 2027 at 10:00 AM, Eastern Time"],
    // Phoenix never changes its clocks, and there the date is the day before.
    ["2027-03-15T06:30:00Z", "America/Phoenix", 24, "Saturday, March 13, 2027 at 11:30 PM"],
    ["2027-06-10T14:00:00Z", NY, 72, "Monday, June 7, 2027 at 10:00 AM, Eastern Time"],
  ]) {
    const b = { startAt: new Date(startAt), timezone, cancelFreeHours };
    const early = text.cancelText(b, new Date(b.startAt.getTime() - 30 * DAY));
    assert.ok(early.includes("for free until " + shown), early);
    assert.match(early, new RegExp("That's " + cancelFreeHours + " hours before the start\\. After that, the seller keeps your deposit\\."));
    // Step through the last week minute by minute: the enforced end is the one written above.
    let last = null;
    for (let t = b.startAt.getTime() - 7 * DAY; t < b.startAt.getTime(); t += 60_000) if (core.cancelTerms(b, new Date(t)) === "free") last = t;
    assert.ok(early.includes("until " + text.dueText(new Date(last), timezone)), startAt);
    assert.equal(text.cancelText(b, new Date(last)), early);
    assert.match(text.cancelText(b, new Date(last + 60_000)), /^The free cancellation time has passed\. .*the seller keeps your deposit\.$/);
  }
});

test("zero hours is free until the start, one hour is singular, and nothing is promised after the start", () => {
  const b = { startAt: "2027-06-10T14:00:00Z", timezone: NY, cancelFreeHours: 0 };
  const before = new Date("2027-06-10T13:59:00Z");
  assert.equal(text.cancelText(b, before), "You can cancel for free until Thursday, June 10, 2027 at 10:00 AM, Eastern Time, when it starts.");
  assert.match(text.cancelText({ ...b, cancelFreeHours: 1 }, new Date("2027-06-10T12:00:00Z")), /That's 1 hour before/);
  assert.equal(text.cancelText(b, new Date(b.startAt)), "The start time has passed, so this can't be canceled.");
});

test("a seller who leaves the box blank is told our default applies, from the rule and not a fixed number", () => {
  assert.match(form.cancelHelp("", 48), /Leave it blank to use our default\..*Free to cancel up to 48 hours before the start\.$/);
  assert.match(form.cancelHelp("", 30), /up to 30 hours before the start\.$/);
  assert.match(form.cancelHelp("12", 48), /up to 12 hours before/);
  assert.match(form.cancelHelp("0", 48), /Free to cancel until the start time\.$/);
  assert.match(form.cancelHelp("", null), /haven't set the default yet/);
  assert.doesNotMatch(form.cancelHelp("", null) + form.cancelHelp("abc", 48), /\d\d/);
});

test("the public page shows our cutoff when the listing has none, and the listing's own when it has", () => {
  const row = (cancelFreeHours) => ({
    title: "T", slug: "t", type: "SERVICE", description: "d", priceCents: 100, currency: "usd", variants: [], media: [], shippingProfile: null, handlingDays: null, publishedAt: null, updatedAt: new Date(),
    category: { name: "C", slug: "c", parent: null }, seller: { displayName: "S", slug: "s", bio: null, logoUrl: null }, territories: [],
    serviceDetail: { durationMinutes: 60, depositBps: 2500, cancelFreeHours, cancelPolicyNote: null, leadTimeHours: 0, licenseNote: null, insuranceNote: null, serviceAreaNote: null },
  });
  assert.equal(store.toPublicListing(row(null), 30).service.freeCancel, "Free to cancel up to 30 hours before the start");
  assert.equal(store.toPublicListing(row(0), 30).service.freeCancel, "Free to cancel until the start time");
  assert.equal(store.toPublicListing(row(null), null).service.freeCancel, null);
});
