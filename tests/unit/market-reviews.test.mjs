// M5e verified-purchase reviews, the parts that need no database: what may be written, who may write it and when, how the
// numbers are worked out, and the promises that moderation never looks at the rating and nothing is offered for a review.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadTs } from "./_market-load.mjs";

const R = await loadTs("src/lib/market/review-core.ts");
const root = path.resolve(new URL("../..", import.meta.url).pathname);
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const at = (iso) => new Date(iso);
/** Source without its comments, so a sentence that says "no rating" can't hide or fake a match. */
const code = (src) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

// ---- Moderation is blind to sentiment ----------------------------------------------------------------

test("a review can only be turned down for one of six reasons, and none of them is about sentiment", () => {
  assert.deepEqual([...R.REVIEW_CODES], ["PERSONAL_INFORMATION", "ABUSIVE_OR_OBSCENE", "DISCRIMINATORY", "FALSE_OR_MISLEADING", "SUSPECTED_FAKE", "UNRELATED"]);
  for (const c of R.REVIEW_CODES) {
    assert.ok(R.CODE_LABEL[c] && R.CODE_BUYER_TEXT[c], c);
    assert.doesNotMatch(c + R.CODE_LABEL[c] + R.CODE_BUYER_TEXT[c], /negative|unhappy|critic|complain|bad review|low rating|disappoint/i, c);
  }
  const schema = read("prisma/schema.prisma");
  const enumBody = schema.match(/enum MarketReviewCode \{([^}]*)\}/)[1].split(/\s+/).filter(Boolean);
  assert.deepEqual(enumBody, [...R.REVIEW_CODES], "the database enum is the same six");
  assert.match(read("prisma/migrations/20270122_market_m5e_reviews/migration.sql"), /CREATE TYPE "MarketReviewCode" AS ENUM \('PERSONAL_INFORMATION', 'ABUSIVE_OR_OBSCENE', 'DISCRIMINATORY', 'FALSE_OR_MISLEADING', 'SUSPECTED_FAKE', 'UNRELATED'\)/);
});

test("turning something down or taking it down needs a code from the list; approving and dismissing take none", () => {
  const ok = (o) => R.parseModeration(o).ok;
  const v = { version: "2027-01-22T10:00:00.000Z" };
  assert.equal(ok({ target: "review", action: "approve", ...v }), true);
  assert.equal(ok({ target: "review", action: "reject", code: "SUSPECTED_FAKE", ...v }), true);
  assert.equal(ok({ target: "review", action: "remove", code: "UNRELATED", note: "Not about this item" }), true);
  assert.equal(ok({ target: "reply", action: "reject", code: "ABUSIVE_OR_OBSCENE" }), true);
  for (const bad of [{}, { code: null }, { code: "" }, { code: "NEGATIVE" }, { code: "UNHAPPY_BUYER" }, { code: "LOW_RATING" }, { code: "unrelated" }]) {
    assert.equal(ok({ target: "review", action: "reject", ...v, ...bad }), false, JSON.stringify(bad));
    assert.equal(ok({ target: "review", action: "remove", ...bad }), false, JSON.stringify(bad));
  }
  assert.equal(ok({ target: "review", action: "approve", code: "UNRELATED", ...v }), false, "a reason only goes with turning something down");
  // Approving or turning down a review says which version of the text was read, so a later edit can't slip through.
  for (const action of ["approve", "reject"]) {
    const extra = action === "reject" ? { code: "UNRELATED" } : {};
    assert.equal(ok({ target: "review", action, ...extra }), false, action + " without a version");
    assert.equal(ok({ target: "review", action, ...extra, version: "not a date" }), false, action + " with a junk version");
    assert.equal(ok({ target: "review", action, ...extra, version: 5 }), false);
  }
  assert.equal(ok({ target: "reply", action: "approve", ...v }), false, "a version only goes with a review");
  assert.equal(ok({ target: "review", action: "remove", code: "UNRELATED", ...v }), false);
  assert.equal(ok({ target: "report", action: "dismiss" }), false, "a dismissal says why");
  assert.equal(ok({ target: "report", action: "dismiss", note: "It follows the rules" }), true);
  assert.equal(ok({ target: "report", action: "remove" }), false);
  assert.equal(ok({ target: "report", action: "remove", code: "DISCRIMINATORY" }), true);
  assert.equal(ok({ target: "report", action: "approve" }), false);
  assert.equal(ok({ target: "review", action: "dismiss" }), false);
  assert.equal(ok({ target: "review", action: "approve", rating: 1, ...v }), false, "no rating field is accepted at all");
  assert.equal(ok({ target: "review", action: "reject", code: "UNRELATED", sortBy: "rating", ...v }), false);
});

test("the admin queue API takes no filter or sort, and the queue items carry no rating", () => {
  const api = read("src/pages/api/admin/market/reviews/index.ts");
  assert.doesNotMatch(api, /req\.(query|body)/, "nothing from the request changes the queue");
  const lib = read("src/lib/market/reviews.ts");
  const start = lib.indexOf("export interface QueueItem");
  const end = lib.indexOf("/** How often each star rating was turned down");
  const queue = code(lib.slice(start, end));
  assert.doesNotMatch(queue, /\brating\b/, "no rating in the item or in what it selects");
  assert.match(queue, /orderBy: \[\{ createdAt: "asc" \}, \{ id: "asc" \}\]/);
  assert.match(queue, /items\.sort\(\(a, b\) => a\.createdAt\.localeCompare\(b\.createdAt\)/);
  const page = code(read("src/pages/admin/market/reviews/index.tsx"));
  assert.doesNotMatch(page, /\bi\.rating|item\.rating|\.sort\(|sortBy|filter\(/, "no sorting or filtering by anything on the page");
});

test("rejection rate by star rating", () => {
  const rows = [
    { rating: 1, status: "PUBLISHED", count: 6 }, { rating: 1, status: "REJECTED", count: 3 }, { rating: 1, status: "REMOVED", count: 1 },
    { rating: 5, status: "PUBLISHED", count: 9 }, { rating: 5, status: "REJECTED", count: 1 },
    { rating: 3, status: "REJECTED", count: 2 },
  ];
  const rates = R.rejectionByStar(rows);
  assert.deepEqual(rates.map((r) => r.rating), [1, 2, 3, 4, 5]);
  assert.deepEqual(rates[0], { rating: 1, decided: 10, rejected: 4, percent: 40 });
  assert.deepEqual(rates[1], { rating: 2, decided: 0, rejected: 0, percent: null }, "no reviews decided is not zero percent");
  assert.deepEqual(rates[2], { rating: 3, decided: 2, rejected: 2, percent: 100 });
  assert.deepEqual(rates[4], { rating: 5, decided: 10, rejected: 1, percent: 10 });
  assert.equal(R.rejectionByStar([{ rating: 4, status: "PUBLISHED", count: 2 }, { rating: 4, status: "REJECTED", count: 1 }])[3].percent, 33.3);
});

// ---- What may be written ---------------------------------------------------------------------------------

test("a review is plain words: links, web addresses, tags and hidden characters are refused", () => {
  const body = (b) => R.parseReviewInput({ rating: 5, body: b });
  assert.equal(body("It arrived quickly and works well.").ok, true);
  for (const bad of [
    "See https://example.com/deal for more", "visit http://x.co", "HTTPS://SHOUTING.EXAMPLE", "ftp://files.example", "go to www.example.net now", "WWW . example", "email me at shop.com", "buy at best-prices.shop", "my site: example.org/offer",
    "check example dot com", "mailto:me@example.test", "javascript:alert(1)", "data:text/html;base64,AAAA", "find me on bit.ly/abc", "try deals.store today",
  ]) {
    const r = body(bad + " and some more words");
    assert.equal(r.ok, false, bad);
    assert.match(r.message, /link|web address/i, bad);
  }
  for (const fine of ["Arrived in 3 days.To be honest I expected less.", "It cost $5.99 and was worth it.", "Great value, 10.5 inches wide.", "Mr. Smith fixed it. Highly recommend!"]) assert.equal(body(fine).ok, true, fine);
  for (const tag of ["<script>alert(1)</script> nice", "<img src=x onerror=alert(1)> nice", "nice <b>bold</b> thing", "nice </div> thing", "<!-- hidden --> nice words", "<?php echo 1 ?> nice words"]) assert.equal(body(tag).ok, false, tag);
  assert.equal(body("I <3 this thing, it's great").ok, true);
  assert.equal(body("a nice\u0000 review text").ok, false);
  assert.equal(body("a nice\u202e review text").ok, false, "text direction tricks");
  assert.equal(body("short").ok, false);
  assert.equal(body("x".repeat(R.BODY.max + 1)).ok, false);
  assert.equal(body("x".repeat(R.BODY.max)).ok, true);
});

test("web addresses are refused however they are written, including the short and spelled-out ones", () => {
  const body = (b) => R.parseReviewInput({ rating: 5, body: b });
  for (const bad of [
    "example.co", "evil.ru", "t.me/abc", "wa.me/123", "bit.do/x", "fb.me/x", "youtu.be/x", "evil.fr", "x.tk", "evil.co.nz", "192.168.0.1", "//evil.example.test", "evil[.]com", "evil(dot)com", "hxxp://evil", "evil .com",
    "evil\u200b.com", "ev\u200bil.c\u200bom", "evil\uff0ecom", "\uff45\uff56\uff49\uff4c\uff0e\uff43\uff4f\uff4d", "evil\u3002com", "evil{.}org", "evil [dot] com", "hxxps://evil", "shop.example.test", "Evil.COM", "Evil.Com/x", "EVIL.IO", "go to evil.me",
    "call 10.0.0.1 now", "evil.ru:8080", "evil.net?x=1", "evil.xyz#top",
  ]) {
    const r = body("Nice product, thanks. " + bad);
    assert.equal(r.ok, false, JSON.stringify(bad));
    assert.match(r.message, /link|web address/i, bad);
  }
  // Honest writing with the space after a full stop missing is not a link.
  for (const fine of [
    "Great product.Info was clear", "Loved it.Top quality", "Arrived early.Shop packed it", "Works well.Live support", "Good price.Store was easy to use", "Fast delivery.Online ordering was simple", "Nice.So happy with it",
    "Loved it.It was great", "Works fine.Page two was clear", "Shipping took 3.5 days, fine", "I paid 20.00 and it was worth it", "Mr.Smith fixed it, thanks", "Good value.Fast shipping and kind seller", "It was ok.thanks again",
  ]) assert.equal(body(fine + " overall, happy.").ok, true, fine);
});

test("a review needs a whole rating from one to five, an optional short title, and nothing else", () => {
  const ok = (o) => R.parseReviewInput(o).ok;
  const base = { body: "Does what it says it does." };
  for (const rating of [1, 2, 3, 4, 5]) assert.equal(ok({ ...base, rating }), true);
  for (const rating of [0, 6, -1, 2.5, "5", null, undefined, NaN, Infinity]) assert.equal(ok({ ...base, rating }), false, String(rating));
  assert.equal(ok({ ...base, rating: 5, title: "Worth it" }), true);
  assert.equal(ok({ ...base, rating: 5, title: "x".repeat(R.TITLE_MAX + 1) }), false);
  assert.equal(ok({ ...base, rating: 5, title: "see www.example.com" }), false);
  assert.equal(R.parseReviewInput({ ...base, rating: 5, title: "  " }).value.title, null);
  assert.equal(ok({ ...base, rating: 5, verified: true }), false, "nobody can claim a verified purchase");
  assert.equal(ok({ ...base, rating: 5, status: "PUBLISHED" }), false);
  assert.equal(ok({ ...base, rating: 5, authorLabel: "Someone Else" }), false);
  assert.equal(ok({ ...base, rating: 5, simulated: false }), false);
  assert.equal(ok("5 stars"), false);
  assert.equal(ok(null), false);
  assert.equal(ok([]), false);
  assert.equal(R.parseReviewInput({ rating: 4, body: "  Line one\r\n\r\n\r\n\r\nLine two  " }).value.body, "Line one\n\nLine two");
});

test("replies and reports from a shop follow the same plain-text rules", () => {
  assert.equal(R.parseReply({ body: "Thanks for the kind words." }).ok, true);
  assert.equal(R.parseReply({ body: "Call us at www.example.com" }).ok, false);
  assert.equal(R.parseReply({ body: "<b>Hi</b> there" }).ok, false);
  assert.equal(R.parseReply({ body: "x".repeat(R.REPLY_MAX + 1) }).ok, false);
  assert.equal(R.parseReply({ body: "Thanks", reviewId: "r1" }).ok, false);
  assert.equal(R.parseSellerReport({ reason: "SUSPECTED_FAKE" }).ok, true);
  assert.equal(R.parseSellerReport({ reason: "NEGATIVE" }).ok, false);
  assert.equal(R.parseSellerReport({ reason: "UNRELATED", note: "x".repeat(R.NOTE_MAX + 1) }).ok, false);
  assert.equal(R.parseSellerReport({ reason: "UNRELATED", hide: true }).ok, false, "a report can't ask for a review to be hidden");
});

test("the author label is a first name and a last initial, and never an email", () => {
  assert.equal(R.authorLabel("Jane Smith"), "Jane S.");
  assert.equal(R.authorLabel("  jane   smith  "), "Jane S.");
  assert.equal(R.authorLabel("Jane Q. Public"), "Jane P.");
  assert.equal(R.authorLabel("Madonna"), "Madonna");
  assert.equal(R.authorLabel("Mary-Jane O'Neil"), "Mary-Jane O.");
  assert.equal(R.authorLabel("Zoë Ångström"), "Zoë Å.");
  assert.equal(R.authorLabel("jane@example.test"), R.ANONYMOUS_LABEL);
  assert.equal(R.authorLabel("jane.smith@example.test Jones"), R.ANONYMOUS_LABEL);
  assert.equal(R.authorLabel("12345 99"), R.ANONYMOUS_LABEL);
  assert.equal(R.authorLabel(""), R.ANONYMOUS_LABEL);
  assert.equal(R.authorLabel(null), R.ANONYMOUS_LABEL);
  assert.equal(R.authorLabel("<script> Smith"), R.ANONYMOUS_LABEL);
  assert.equal(R.authorLabel("Jane 4"), "Jane");
  assert.doesNotMatch(R.authorLabel("Jane Smithson"), /mithson/);
});

// ---- Who can review, and until when ----------------------------------------------------------------------------

const goods = (over = {}) => ({ listingType: "GOODS_PHYSICAL", orderPaidAt: at("2027-01-01T00:00:00Z"), partStatus: "DELIVERED", deliveredAt: at("2027-01-10T12:00:00Z"), bookingStatus: null, bookingCompletedAt: null, bookingEndAt: null, ...over });
const service = (over = {}) => ({ listingType: "SERVICE", orderPaidAt: at("2027-01-01T00:00:00Z"), partStatus: "PAID", deliveredAt: null, bookingStatus: "COMPLETED", bookingCompletedAt: at("2027-01-10T12:00:00Z"), bookingEndAt: at("2027-01-10T10:00:00Z"), ...over });
const NOW = at("2027-01-11T00:00:00Z");

test("a goods line can be reviewed once it was delivered, and not before", () => {
  const yes = (f) => R.checkEligibility(f, 90, NOW).ok;
  const why = (f) => R.checkEligibility(f, 90, NOW).code;
  for (const partStatus of ["PENDING", "PAID", "ACCEPTED", "SHIPPED"]) assert.equal(yes(goods({ partStatus, deliveredAt: null })), false, partStatus);
  assert.equal(why(goods({ partStatus: "SHIPPED", deliveredAt: null })), "not_delivered");
  assert.equal(yes(goods({ partStatus: "DELIVERED" })), true);
  assert.equal(yes(goods({ partStatus: "COMPLETED" })), true);
  assert.equal(yes(goods({ partStatus: "CANCELED", deliveredAt: null })), false);
  assert.equal(why(goods({ partStatus: "CANCELED", deliveredAt: null })), "not_delivered");
  assert.equal(yes(goods({ partStatus: "DELIVERED", deliveredAt: null })), false, "a status without a delivery date proves nothing");
  assert.equal(yes(goods({ orderPaidAt: null })), false);
  assert.equal(why(goods({ orderPaidAt: null })), "not_paid");
  assert.equal(yes(goods({ listingType: "GOODS_DIGITAL" })), true);
  // The status decides as well as the date: a date on a part that isn't delivered doesn't open it.
  for (const partStatus of ["PAID", "ACCEPTED", "SHIPPED", "CANCELED", "PENDING"]) assert.equal(yes(goods({ partStatus, deliveredAt: at("2027-01-10T12:00:00Z") })), false, partStatus + " with a date");
});

test("a refund after delivery doesn't take away the right to review; a refund before it does", () => {
  assert.equal(R.checkEligibility(goods({ partStatus: "REFUNDED" }), 90, NOW).ok, true);
  const never = R.checkEligibility(goods({ partStatus: "REFUNDED", deliveredAt: null }), 90, NOW);
  assert.equal(never.ok, false);
  assert.equal(never.code, "never_delivered");
  assert.equal(R.checkEligibility(service({ partStatus: "REFUNDED" }), 90, NOW).ok, true, "a completed booking that was refunded");
});

test("a service can be reviewed only once its booking is completed", () => {
  const yes = (f) => R.checkEligibility(f, 90, NOW).ok;
  for (const bookingStatus of ["PENDING_PAYMENT", "CONFIRMED", "AWAITING_BALANCE", "UNPAID_BALANCE", "CANCELED_BY_BUYER", "CANCELED_BY_SELLER", "NO_SHOW", "EXPIRED", null]) assert.equal(yes(service({ bookingStatus })), false, String(bookingStatus));
  assert.equal(R.checkEligibility(service({ bookingStatus: "CONFIRMED" }), 90, NOW).code, "not_completed");
  assert.equal(yes(service()), true);
  assert.equal(yes(service({ partStatus: "DELIVERED" })), true, "the sub-order status of a booking doesn't matter");
  assert.equal(R.checkEligibility(service({ bookingCompletedAt: null }), 90, NOW).opensAt.toISOString(), "2027-01-10T10:00:00.000Z", "falls back to when the booking ended");
  assert.equal(yes(service({ bookingCompletedAt: null, bookingEndAt: null })), false);
  assert.equal(yes(service({ orderPaidAt: null })), false);
});

test("the review window runs from delivery or completion, to the minute", () => {
  const f = goods({ deliveredAt: at("2027-01-10T12:00:00Z") });
  const closes = at("2027-04-10T12:00:00Z");
  assert.equal(R.checkEligibility(f, 90, closes).ok, true, "on the last moment");
  const late = R.checkEligibility(f, 90, new Date(closes.getTime() + 1));
  assert.equal(late.ok, false);
  assert.equal(late.code, "window_closed");
  assert.match(late.message, /90 days/);
  assert.equal(R.checkEligibility(f, 1, at("2027-01-11T12:00:00Z")).ok, true);
  assert.equal(R.checkEligibility(f, 1, at("2027-01-11T12:00:01Z")).ok, false);
  assert.equal(R.checkEligibility(f, 90, at("2027-01-10T11:00:00Z")).ok, true, "before it opens isn't a window problem");
});

test("a review can be changed once, inside the edit window", () => {
  const r = (over = {}) => ({ status: "PUBLISHED", editedAt: null, createdAt: at("2027-02-01T00:00:00Z"), ...over });
  assert.equal(R.canEdit(r(), 14, at("2027-02-15T00:00:00Z")).ok, true);
  assert.equal(R.canEdit(r(), 14, at("2027-02-15T00:00:01Z")).ok, false);
  assert.equal(R.canEdit(r({ editedAt: at("2027-02-02T00:00:00Z") }), 14, at("2027-02-03T00:00:00Z")).ok, false);
  assert.equal(R.canEdit(r(), 0, at("2027-02-01T00:00:01Z")).ok, false, "zero days is no edits");
  assert.equal(R.canEdit(r({ status: "REMOVED" }), 14, at("2027-02-02T00:00:00Z")).ok, false);
  for (const status of ["PENDING", "PUBLISHED", "REJECTED"]) assert.equal(R.canEdit(r({ status }), 14, at("2027-02-02T00:00:00Z")).ok, true, status);
});

// ---- Counting and showing ------------------------------------------------------------------------------------

test("averages count the counts they are given, always say how many, and never invent an average for none", () => {
  const none = R.summarize({});
  assert.deepEqual([none.count, none.average], [0, null]);
  assert.equal(R.summaryText(none), "No reviews yet");
  const one = R.summarize({ 5: 1 });
  assert.equal(R.summaryText(one), "5.0 out of 5 from 1 review");
  const some = R.summarize({ 5: 2, 4: 1, 1: 1 });
  assert.deepEqual([some.count, some.average], [4, 3.8]);
  assert.equal(R.summaryText(some), "3.8 out of 5 from 4 reviews");
  assert.equal(R.summarize({ 1: 1, 2: 1 }).average, 1.5);
  assert.equal(R.summarize({ 4: 2, 5: 1 }).average, 4.3, "4.33 rounds to one decimal");
  assert.deepEqual(R.summarize({ 9: 5, 0: 2, 3: -4, 2: 1.9 }).byStar, { 1: 0, 2: 1, 3: 0, 4: 0, 5: 0 }, "stars outside one to five, negatives and fractions count for nothing");
  assert.match(R.starsText(1), /1 star out of 5/);
});

test("structured data has aggregateRating only when at least one review is published", () => {
  const ld = { "@type": "Product", name: "x" };
  assert.equal("aggregateRating" in R.withAggregateRating(ld, R.summarize({})), false);
  assert.equal(R.aggregateRating(R.summarize({})), null);
  assert.equal(R.aggregateRating({ count: 0, average: 4, byStar: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 } }), null, "no count, no rating, whatever the average says");
  const one = R.withAggregateRating(ld, R.summarize({ 4: 1 }));
  assert.deepEqual(one.aggregateRating, { "@type": "AggregateRating", ratingValue: "4.0", reviewCount: 1, bestRating: "5", worstRating: "1" });
  assert.equal(ld.aggregateRating, undefined, "the original isn't changed");
  const page = read("src/pages/market/l/[slug].tsx");
  assert.match(page, /withAggregateRating\(listingJsonLd\(/);
  assert.match(page, /reviews \? withAggregateRating/, "no reviews feature, no rating");
  assert.doesNotMatch(read("src/lib/market/storefront-core.ts"), /aggregateRating/, "the plain listing data never carries one");
});

test("public reviews are published only, and a simulated order's review shows on Preview alone", () => {
  assert.deepEqual(R.publicWhere({ vercelEnv: "production" }), { status: "PUBLISHED", simulated: false });
  assert.deepEqual(R.publicWhere({ vercelEnv: "preview" }), { status: "PUBLISHED" });
  for (const vercelEnv of ["development", null, undefined, "", "staging"]) assert.deepEqual(R.publicWhere({ vercelEnv }), { status: "PUBLISHED", simulated: false }, String(vercelEnv));
  const lib = read("src/lib/market/reviews.ts");
  const reads = lib.slice(lib.indexOf("// ---- What the public sees"), lib.indexOf("// ---- The shop's side"));
  assert.match(reads, /\.\.\.visible\(\)/);
  assert.doesNotMatch(reads, /authorUserId/, "the public never gets the writer's account");
  assert.doesNotMatch(reads, /orderBy:[^\n]*rating/, "the rating never orders reviews");
  const shop = lib.slice(lib.indexOf("// ---- The shop's side"), lib.indexOf("// ---- The admin's queue"));
  assert.match(shop, /\.\.\.visible\(\)/);
  const shopReads = code(shop.slice(shop.indexOf("export async function loadShopReviews"), shop.indexOf("export interface ShopActor")));
  assert.doesNotMatch(shopReads, /authorUserId|author:\s*\{|email|authorEmail/, "the shop sees a label, not the buyer");
});

// ---- Nothing is offered, and the words stay plain ---------------------------------------------------------------------

test("the request, the pages and the emails offer nothing for a review", () => {
  const files = [
    "src/lib/market/review-core.ts", "src/lib/emails/market-review.ts", "src/lib/market/review-requests.ts", "src/lib/market/review-notify.ts", "src/lib/market/reviews.ts",
    "src/pages/account/market-reviews.tsx", "src/pages/account/seller/reviews.tsx", "src/pages/admin/market/reviews/index.tsx", "src/components/market/Reviews.tsx",
  ];
  const text = files.map((f) => code(read(f))).join("\n");
  assert.doesNotMatch(text, /discount|coupon|promo code|reward|\bfree\b|gift|points|in exchange|in return|giveaway|prize|% off|cash back|earn |incentiv/i);
  assert.doesNotMatch(text, /escrow|\u2014/i, "no escrow, no em dashes");
  const request = R.requestText({ title: "Mug", shop: "Clay Co", service: false, closesOn: "April 10, 2027" });
  assert.match(request.body, /Mug/);
  assert.match(request.body, /April 10, 2027/);
  assert.doesNotMatch(JSON.stringify(request), /\$|%|free|discount|reward/i);
  assert.match(R.requestText({ title: "Fix", shop: "S", service: true, closesOn: "x" }).body, /booked/);
});

test("the review request is saved once per line, to everyone who could review, whatever happened since", () => {
  const job = read("src/lib/market/review-requests.ts");
  assert.match(job, /marketReviewRequest\.create/, "one row per line is the lock");
  assert.match(job, /skipDuplicates: true/);
  assert.doesNotMatch(job, /marketCase|marketChargeback|marketRefund|refundedCents|cases:/, "case, dispute and refund history never decide who is asked");
  assert.doesNotMatch(job, /await\s+(enrollInJourneys|recordEvent)/);
  const email = read("src/lib/market/review-notify.ts");
  assert.match(email, /NOT_NEEDED/);
  assert.match(read("src/lib/market/order-notify.ts"), /reviewRequestEmail\(n\)/);
  const cron = read("src/pages/api/cron.ts");
  assert.match(cron, /tryRequestReviews\(\)/);
  assert.match(cron, /reviews = await tryRequestReviews\(\);\n\s*\}/, "it runs even when the cases sweep failed");
  const schema = read("prisma/schema.prisma");
  assert.match(schema, /model MarketReviewRequest \{[^}]*orderLineId\s+String\s+@unique/);
});

test("every route and page is registered once, and the new ones sit behind the marketplace switch and the review policy", () => {
  const audit = read("scripts/audit-v62-routes.mjs");
  for (const route of [
    "/account/market-reviews", "/account/seller/reviews", "/admin/market/reviews", "/api/market/reviews", "/api/market/reviews/[id]", "/api/market/listings/[id]/reviews",
    "/api/market/seller/reviews", "/api/market/seller/reviews/[id]/reply", "/api/market/seller/reviews/[id]/report", "/api/admin/market/reviews", "/api/admin/market/reviews/[id]/moderate",
  ]) {
    assert.equal(audit.split('"' + route + '"').length - 1, 1, route);
    const file = route.startsWith("/api") ? "src/pages" + route + ".ts" : "src/pages" + route + ".tsx";
    const alt = path.join(root, file.replace(/\.tsx?$/, "/index" + path.extname(file)));
    assert.ok(fs.existsSync(path.join(root, file)) || fs.existsSync(alt), route);
  }
  for (const f of ["src/pages/api/market/reviews/index.ts", "src/pages/api/market/reviews/[id].ts", "src/pages/api/market/seller/reviews/index.ts", "src/pages/api/market/seller/reviews/[id]/reply.ts", "src/pages/api/market/seller/reviews/[id]/report.ts"]) {
    assert.match(read(f), /caseRoute\(req, res, \[/, f + " follows the marketplace switch");
  }
  assert.match(read("src/pages/api/market/listings/[id]/reviews.ts"), /requireMarketApi/);
  const lib = read("src/lib/market/reviews.ts");
  for (const fn of ["submitReview", "editReview", "replyToReview", "reportReview"]) {
    const body = lib.slice(lib.indexOf("export async function " + fn));
    assert.match(body.slice(0, 400), /reviewsOn\(\)/, fn + " stops while a policy value is unset");
  }
  assert.match(read("src/lib/market/review-base.ts"), /isMarketEnabled\(\)/);
  assert.doesNotMatch(code(read("src/lib/market/review-base.ts")), /recommended|\?\? \d+|\|\| \d+/, "no fallback to a recommended value");
});

test("the shop can reply and report, and nothing in its routes can change or hide a review", () => {
  const routes = ["src/pages/api/market/seller/reviews/index.ts", "src/pages/api/market/seller/reviews/[id]/reply.ts", "src/pages/api/market/seller/reviews/[id]/report.ts"].map(read).join("\n");
  assert.doesNotMatch(routes, /marketReview\.(update|delete|updateMany|deleteMany)|status:\s*"(REMOVED|REJECTED)"/);
  const lib = read("src/lib/market/reviews.ts");
  const shop = lib.slice(lib.indexOf("// ---- The shop's side"), lib.indexOf("// ---- The admin's queue"));
  assert.doesNotMatch(shop, /marketReview\.(update|delete|updateMany|deleteMany)\(/);
  assert.doesNotMatch(shop, /marketReviewReply\.(update|delete|updateMany|deleteMany)\(/, "a reply can't be changed or deleted by the shop either");
  const page = read("src/pages/account/seller/reviews.tsx");
  assert.doesNotMatch(page, /Hide|Delete|Remove this review/);
});

test("nothing on the public pages writes HTML straight into the page", () => {
  assert.doesNotMatch(read("src/components/market/Reviews.tsx"), /dangerouslySetInnerHTML|innerHTML/);
  assert.doesNotMatch(read("src/pages/account/market-reviews.tsx"), /dangerouslySetInnerHTML|innerHTML/);
  assert.doesNotMatch(read("src/pages/admin/market/reviews/index.tsx"), /dangerouslySetInnerHTML|innerHTML/);
});
