// M5e verified-purchase reviews against a real, throwaway Postgres (see _market-db.mjs for how to run it): the migration's checks
// and keys, who may review, one review per line under concurrency, the daily limit, moderation, what the public sees, deleting an
// account, and the review request going out once per line. Skipped unless MARKET_TEST_PG_URL is set.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { connect, db, disconnect, mails, quiet, rnd, shop, skip, stubs, user } from "./_market-db.mjs";
import { loadServer, loadTs } from "./_market-load.mjs";

const DAY = 86_400_000;
const POLICY = { windowDays: "90", premoderate: "1", editWindowDays: "14", sellerReply: "1" };
const KEYS = Object.keys(POLICY);
const key = (k) => "market.policy.reviews." + k;
const flags = { on: true, env: "preview" };
const who = { session: null };
let reviews, requests, notify, core, base;
let admin, admin2;

before(async () => {
  await connect();
  if (skip) return;
  base = {
    ...stubs,
    "@/lib/auth": { authOptions: {} },
    "next-auth": { getServerSession: async () => who.session && { user: who.session } },
    "@/lib/market/flags": { getMarketFlags: async () => ({ enabled: flags.on }), isMarketEnabled: async () => flags.on, marketEnv: () => ({ vercelEnv: flags.env }), isBookingEnabled: async () => true },
  };
  reviews = loadServer("src/lib/market/reviews.ts", base);
  // The page always sends the version it showed. Most tests don't care about it, so it is filled in with the current one, unless the test passes its own.
  const decide = reviews.moderate;
  reviews.moderate = async (by_, adminId, id, input) => {
    if (input.target !== "review" || !["approve", "reject"].includes(input.action) || input.version !== undefined) return decide(by_, adminId, id, input);
    const row = await db.marketReview.findUnique({ where: { id }, select: { updatedAt: true } });
    return decide(by_, adminId, id, { ...input, version: row ? row.updatedAt.toISOString() : null });
  };
  reviews.moderateAsSent = decide;
  requests = loadServer("src/lib/market/review-requests.ts", base);
  notify = loadServer("src/lib/market/review-notify.ts", base);
  core = await loadTs("src/lib/market/review-core.ts");
  admin = await db.user.create({ data: { email: "admin-" + rnd() + "@example.test", name: "Admin One", adminRole: "ADMIN" } });
  admin2 = await db.user.create({ data: { email: "admin-" + rnd() + "@example.test", name: "Admin Two", adminRole: "ADMIN" } });
});
after(async () => {
  if (!skip) await db.setting.deleteMany({ where: { key: { in: KEYS.map(key) } } });
  await disconnect();
});

async function setPolicy(values = POLICY) {
  for (const k of KEYS) {
    const v = values[k];
    if (v === null || v === undefined) await db.setting.deleteMany({ where: { key: key(k) } });
    else await db.setting.upsert({ where: { key: key(k) }, create: { key: key(k), value: v }, update: { value: v } });
  }
  flags.on = true;
  flags.env = "preview";
}

const rejects = (promise, code) => assert.rejects(promise, (err) => { assert.equal(err.code, code, err.message); return true; });
const ip = { ip: "1.2.3.4" };
const text = (extra = "") => "It arrived on time and does what it says it does. " + extra;
const submit = (buyer, lineId, over = {}, opts = {}) => reviews.submitReview({ id: buyer.id, email: buyer.email }, lineId, { lineId, rating: 5, body: text(), ...over }, { ...ip, ...opts });
const by = (a) => ({ actor: { id: a.id, email: a.email }, ip: "1.2.3.4" });
const audits = (action, resourceId) => db.auditLog.count({ where: { action, ...(resourceId ? { resourceId } : {}) } });

/** One paid line, put straight in the database, with its own shop unless `shop` is given. */
async function sale(o = {}) {
  const sh = o.shop ?? (await shop());
  const buyer = o.who ?? (await user());
  const type = o.type ?? "GOODS_PHYSICAL";
  const category = await db.marketCategory.create({ data: { slug: "c-" + rnd(), name: "Things", taxCode: "txcd_99999999" } });
  const listing = o.listing ?? (await db.marketListing.create({ data: { sellerId: sh.seller.id, type, status: "APPROVED", title: "Item " + rnd(), slug: "i-" + rnd(), description: "x", categoryId: category.id, priceCents: 5000 } }));
  const delivered = o.deliveredAt === undefined ? new Date(Date.now() - 2 * DAY) : o.deliveredAt;
  const order = await db.marketOrder.create({
    data: {
      buyerId: buyer.id, status: "PAID", paidAt: o.paid === false ? null : new Date(Date.now() - 5 * DAY), subtotalCents: 5000, shippingCents: 0, totalCents: 5000,
      transferGroup: "mkt_" + rnd() + rnd(), expiresAt: new Date(), simulated: o.simulated ?? true,
      subOrders: {
        create: {
          sellerId: sh.seller.id, status: o.status ?? "DELIVERED", deliveredAt: delivered, ...(["SHIPPED", "DELIVERED", "COMPLETED"].includes(o.status ?? "DELIVERED") && type !== "SERVICE" ? { shippedAt: new Date(Date.now() - 4 * DAY), carrier: "USPS", trackingNumber: "TRACK12345" } : {}), itemsCents: 5000, shippingCents: 0, platformFeeCents: 750, sellerNetCents: 4250,
          lines: { create: { listingId: listing.id, titleSnapshot: listing.title, type, quantity: 1, unitPriceCents: 5000, grossCents: 5000, platformFeeCents: 750, refundedCents: o.refundedCents ?? 0, termsSnapshot: {}, termsHash: "x" } },
        },
      },
    },
    include: { subOrders: { include: { lines: true } } },
  });
  const line = order.subOrders[0].lines[0];
  let booking = null;
  if (o.booking) {
    const endAt = new Date(Date.now() - DAY);
    booking = await db.booking.create({
      data: {
        orderLineId: line.id, listingId: listing.id, sellerId: sh.seller.id, buyerId: buyer.id, status: o.booking.status, startAt: new Date(endAt.getTime() - 3_600_000), endAt, completedAt: o.booking.completedAt ?? null,
        timezone: "UTC", serviceAddress: {}, priceCents: 5000, depositCents: 1000, balanceCents: 4000, cancelFreeHours: 48,
      },
    });
  }
  return { sh, buyer, listing, order, sub: order.subOrders[0], line, lineId: line.id, booking };
}

const reviewOf = (lineId) => db.marketReview.findUnique({ where: { orderLineId: lineId } });
/** The queue shows the oldest 200 of each kind, so what earlier tests left waiting is cleared first. */
async function drain() {
  await db.marketReview.updateMany({ where: { status: "PENDING" }, data: { status: "REJECTED", moderationCode: "UNRELATED" } });
  await db.marketReviewReply.updateMany({ where: { status: "PENDING" }, data: { status: "REJECTED", moderationCode: "UNRELATED" } });
  await db.marketReviewReport.updateMany({ where: { status: "OPEN" }, data: { status: "DISMISSED" } });
}
const publish = (reviewId) => reviews.moderate(by(admin), admin.id, reviewId, { target: "review", action: "approve", code: null, note: null });

// ---- the migration ------------------------------------------------------------------------------

test("the migration made the keys and checks it promised", { skip }, async () => {
  const a = await sale();
  const base = { orderLineId: a.lineId, listingId: a.listing.id, sellerId: a.sh.seller.id, authorLabel: "Jane S.", body: "Good", windowDays: 90, premoderated: true };
  await assert.rejects(db.marketReview.create({ data: { ...base, rating: 0 } }), /rating_range/);
  await assert.rejects(db.marketReview.create({ data: { ...base, rating: 6 } }), /rating_range/);
  await assert.rejects(db.marketReview.create({ data: { ...base, rating: 3, status: "REJECTED" } }), /turned_down_has_code/);
  await assert.rejects(db.marketReview.create({ data: { ...base, rating: 3, status: "REMOVED" } }), /turned_down_has_code/);
  await assert.rejects(db.marketReview.create({ data: { ...base, rating: 3, windowDays: 0 } }), /window_days/);
  await assert.rejects(db.marketReview.create({ data: { ...base, rating: 3, body: "" } }), /text_length/);
  await assert.rejects(db.marketReview.create({ data: { ...base, rating: 3, title: "x".repeat(201) } }), /text_length/);
  const ok = await db.marketReview.create({ data: { ...base, rating: 3, status: "REJECTED", moderationCode: "UNRELATED" } });
  await assert.rejects(db.marketReview.create({ data: { ...base, rating: 4 } }), (err) => err.code === "P2002", "one review per line");
  await assert.rejects(db.marketReviewReply.create({ data: { reviewId: ok.id, sellerId: a.sh.seller.id, body: "x", status: "REJECTED" } }), /turned_down_has_code/);
  const reply = await db.marketReviewReply.create({ data: { reviewId: ok.id, sellerId: a.sh.seller.id, body: "Thanks" } });
  await assert.rejects(db.marketReviewReply.create({ data: { reviewId: ok.id, sellerId: a.sh.seller.id, body: "Again" } }), (err) => err.code === "P2002", "one reply per review");
  assert.ok(reply.id);
  const codes = (await db.$queryRaw`SELECT unnest(enum_range(NULL::"MarketReviewCode"))::text AS v`).map((r) => r.v);
  assert.deepEqual(codes, [...core.REVIEW_CODES]);
  const fks = await db.$queryRaw`SELECT conname, confdeltype FROM pg_constraint WHERE contype = 'f' AND conrelid IN ('"MarketReview"'::regclass, '"MarketReviewReply"'::regclass, '"MarketReviewReport"'::regclass, '"MarketReviewRequest"'::regclass)`;
  const del = Object.fromEntries(fks.map((f) => [f.conname, f.confdeltype]));
  assert.equal(del.MarketReview_authorUserId_fkey, "n", "an account going away sets the author to null");
  assert.equal(del.MarketReviewReply_authorUserId_fkey, "n");
  for (const name of ["MarketReview_orderLineId_fkey", "MarketReview_listingId_fkey", "MarketReview_sellerId_fkey", "MarketReviewReply_reviewId_fkey", "MarketReviewRequest_orderLineId_fkey"]) assert.equal(del[name], "r", name);
});

// ---- off until the owner decides ------------------------------------------------------------------------

test("reviews stay off while the marketplace is off or any of the three policy values is unset, and nothing falls back", { skip }, async () => {
  const a = await sale();
  for (const unset of ["windowDays", "premoderate", "editWindowDays"]) {
    await setPolicy({ ...POLICY, [unset]: null });
    await rejects(submit(a.buyer, a.lineId), "reviews_off");
    assert.equal(await reviews.loadBuyerReviews(a.buyer.id), null, unset);
    assert.equal(await reviews.loadListingReviews(a.listing.slug, true), null, unset);
    assert.equal(await reviews.loadSellerReviews(a.sh.seller.slug, true), null, unset);
    assert.equal(await reviews.loadShopReviews(a.sh.seller.id, 1), null, unset);
    assert.equal((await requests.requestReviews({ limit: 1000 })).off, true, unset);
  }
  await setPolicy();
  flags.on = false;
  await rejects(submit(a.buyer, a.lineId), "reviews_off");
  assert.equal((await requests.requestReviews({ limit: 1000 })).off, true);
  flags.on = true;
  assert.equal(await db.marketReview.count({ where: { orderLineId: a.lineId } }), 0);
  assert.equal(await db.marketReviewRequest.count({ where: { orderLineId: a.lineId } }), 0);
  // An unusable value counts as unset, not as something close to it.
  await db.setting.update({ where: { key: key("windowDays") }, data: { value: "ninety" } });
  await rejects(submit(a.buyer, a.lineId), "reviews_off");
  await setPolicy();
  assert.equal((await submit(a.buyer, a.lineId)).status, "PENDING");
});

// ---- who may review -------------------------------------------------------------------------------------

test("each state of a goods line decides whether it can be reviewed, and a refund after delivery doesn't take it away", { skip }, async () => {
  await setPolicy();
  const cases = [
    ["PAID", null, "review_not_open"], ["ACCEPTED", null, "review_not_open"], ["SHIPPED", null, "review_not_open"], ["CANCELED", null, "review_not_open"],
    ["REFUNDED", null, "review_not_open"], ["DELIVERED", new Date(Date.now() - DAY), null], ["COMPLETED", new Date(Date.now() - DAY), null], ["REFUNDED", new Date(Date.now() - DAY), null],
  ];
  for (const [status, deliveredAt, refusal] of cases) {
    const a = await sale({ status, deliveredAt, refundedCents: status === "REFUNDED" ? 5000 : 0 });
    if (refusal) await rejects(submit(a.buyer, a.lineId), refusal);
    else assert.equal((await submit(a.buyer, a.lineId)).status, "PENDING", status);
    assert.equal(await db.marketReview.count({ where: { orderLineId: a.lineId } }), refusal ? 0 : 1, status);
  }
  const unpaid = await sale({ paid: false });
  await rejects(submit(unpaid.buyer, unpaid.lineId), "review_not_open");
  const partly = await sale({ status: "COMPLETED", refundedCents: 2000 });
  assert.equal((await submit(partly.buyer, partly.lineId)).status, "PENDING", "a partial refund changes nothing");
});

test("a service can be reviewed only when its booking is completed", { skip }, async () => {
  await setPolicy();
  for (const status of ["CONFIRMED", "AWAITING_BALANCE", "UNPAID_BALANCE", "CANCELED_BY_BUYER", "CANCELED_BY_SELLER", "NO_SHOW"]) {
    const a = await sale({ type: "SERVICE", status: "PAID", deliveredAt: null, booking: { status } });
    await rejects(submit(a.buyer, a.lineId), "review_not_open");
  }
  const done = await sale({ type: "SERVICE", status: "PAID", deliveredAt: null, booking: { status: "COMPLETED", completedAt: new Date(Date.now() - 3_600_000) } });
  assert.equal((await submit(done.buyer, done.lineId)).status, "PENDING");
  const refunded = await sale({ type: "SERVICE", status: "REFUNDED", deliveredAt: null, refundedCents: 5000, booking: { status: "COMPLETED", completedAt: new Date(Date.now() - 3_600_000) } });
  assert.equal((await submit(refunded.buyer, refunded.lineId)).status, "PENDING", "a refunded visit that was done");
  const noBooking = await sale({ type: "SERVICE", status: "PAID", deliveredAt: null });
  await rejects(submit(noBooking.buyer, noBooking.lineId), "review_not_open");
});

test("only the buyer of the line can review it, and what they send can't claim a purchase", { skip }, async () => {
  await setPolicy();
  const a = await sale(), stranger = await user();
  await rejects(submit(stranger, a.lineId), "review_line_not_found");
  await rejects(submit(a.buyer, "no-such-line"), "review_line_not_found");
  for (const extra of [{ verified: true }, { status: "PUBLISHED" }, { authorLabel: "Jo W." }, { simulated: false }, { authorUserId: stranger.id }, { sellerId: "x" }]) await rejects(submit(a.buyer, a.lineId, extra), "review_invalid");
  assert.equal(await db.marketReview.count({ where: { orderLineId: a.lineId } }), 0);
  const r = await submit(a.buyer, a.lineId);
  const row = await db.marketReview.findUniqueOrThrow({ where: { id: r.id } });
  assert.deepEqual([row.authorUserId, row.listingId, row.sellerId, row.simulated, row.windowDays, row.premoderated], [a.buyer.id, a.listing.id, a.sh.seller.id, true, 90, true]);
  assert.equal(await audits("market.review.submitted", r.id), 1);
});

test("a person on the shop's team can't review what it sold, and every try is audited", { skip }, async () => {
  await setPolicy();
  const s = await shop(), manager = await user(), staff = await user();
  await db.sellerMember.createMany({ data: [{ sellerId: s.seller.id, userId: manager.id, role: "MANAGER" }, { sellerId: s.seller.id, userId: staff.id, role: "STAFF" }] });
  for (const person of [s.owner, manager, staff]) {
    const a = await sale({ shop: s, who: person });
    await rejects(submit(person, a.lineId), "review_own_shop");
    await rejects(submit(person, a.lineId), "review_own_shop");
    assert.equal(await audits("market.review.blocked_self", a.lineId), 2, "both tries");
    assert.equal(await db.marketReview.count({ where: { orderLineId: a.lineId } }), 0);
    const mine = await reviews.loadBuyerReviews(person.id);
    assert.ok(!mine.toReview.some((l) => l.lineId === a.lineId), "it isn't even offered");
  }
  const meta = await db.auditLog.findFirst({ where: { action: "market.review.blocked_self" } });
  assert.equal(meta.actorId !== null, true);
});

test("the review window runs from delivery, using the window in force when the buyer was asked", { skip }, async () => {
  await setPolicy();
  const a = await sale({ deliveredAt: new Date("2027-03-01T12:00:00Z") });
  const closes = new Date("2027-05-30T12:00:00Z");
  await rejects(submit(a.buyer, a.lineId, {}, { now: new Date(closes.getTime() + 1) }), "review_not_open");
  assert.equal((await submit(a.buyer, a.lineId, {}, { now: closes })).status, "PENDING");
  // A request fixes the window it was sent under. A later policy change doesn't move it.
  const b = await sale({ deliveredAt: new Date("2027-03-01T12:00:00Z") });
  await db.marketReviewRequest.create({ data: { orderLineId: b.lineId, windowDays: 10 } });
  await setPolicy({ ...POLICY, windowDays: "365" });
  await rejects(submit(b.buyer, b.lineId, {}, { now: new Date("2027-03-11T12:00:01Z") }), "review_not_open");
  assert.equal((await submit(b.buyer, b.lineId, {}, { now: new Date("2027-03-11T12:00:00Z") })).status, "PENDING");
  await setPolicy();
});

test("one review per line, even when many arrive at once", { skip }, async () => {
  await setPolicy();
  const a = await sale();
  const results = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => submit(a.buyer, a.lineId, { rating: (i % 5) + 1 })));
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  for (const r of results.filter((x) => x.status === "rejected")) assert.equal(r.reason.code, "review_exists");
  assert.equal(await db.marketReview.count({ where: { orderLineId: a.lineId } }), 1);
  const row = await reviewOf(a.lineId);
  assert.equal(await audits("market.review.submitted", row.id), 1, "one audit row for the one review");
});

test("ten reviews a person a day", { skip }, async () => {
  await setPolicy();
  const buyer = await user();
  const lines = [];
  for (let i = 0; i < 11; i++) lines.push((await sale({ who: buyer })).lineId);
  for (const id of lines.slice(0, 10)) await submit(buyer, id);
  await rejects(submit(buyer, lines[10]), "review_rate_limited");
  assert.equal(await db.marketReview.count({ where: { authorUserId: buyer.id } }), 10);
  // Someone else isn't held back by it, and a refused try before that point doesn't count.
  const other = await user(), a = await sale({ who: other, status: "SHIPPED", deliveredAt: null });
  await rejects(submit(other, a.lineId), "review_not_open");
  const entry = await db.rateLimitEntry.findUnique({ where: { key: "mkt-review:" + other.id } });
  assert.equal(entry, null, "a refused try is not counted");
});

test("links, tags and scripts are refused, nothing is saved, and what is saved comes back as plain text", { skip }, async () => {
  await setPolicy();
  const a = await sale();
  for (const body of ["Great, see https://spam.example/buy", "Visit www.spam.example today", "<script>alert(1)</script> arrived fine", "<img src=x onerror=alert(1)> nice thing", "email buyer@example.test or spam.shop for deals"]) {
    await rejects(submit(a.buyer, a.lineId, { body }), "review_invalid");
  }
  await rejects(submit(a.buyer, a.lineId, { title: "go to http://x.test" }), "review_invalid");
  assert.equal(await db.marketReview.count({ where: { orderLineId: a.lineId } }), 0);
  await setPolicy({ ...POLICY, premoderate: "0" });
  const ok = await submit(a.buyer, a.lineId, { body: "I <3 it & it's \"great\": 5 > 4 and 1 < 2 for the price." });
  assert.equal(ok.status, "PUBLISHED");
  const page = await reviews.loadListingReviews(a.listing.slug, true);
  assert.equal(page.reviews[0].body, "I <3 it & it's \"great\": 5 > 4 and 1 < 2 for the price.", "kept as typed, and escaped when drawn (React)");
  await setPolicy();
});

test("the author label is set when the review is written and doesn't follow a later name change", { skip }, async () => {
  await setPolicy();
  const named = await db.user.create({ data: { email: "n-" + rnd() + "@example.test", name: "Priya Raman-Iyer" } });
  const a = await sale({ who: named });
  const r = await submit(named, a.lineId);
  assert.equal((await db.marketReview.findUniqueOrThrow({ where: { id: r.id } })).authorLabel, "Priya R.");
  await db.user.update({ where: { id: named.id }, data: { name: "Someone Else Entirely" } });
  assert.equal((await db.marketReview.findUniqueOrThrow({ where: { id: r.id } })).authorLabel, "Priya R.");
  const byEmail = await db.user.create({ data: { email: "b-" + rnd() + "@example.test", name: "who@example.test" } });
  const b = await sale({ who: byEmail });
  assert.equal((await db.marketReview.findUniqueOrThrow({ where: { id: (await submit(byEmail, b.lineId)).id } })).authorLabel, "A buyer");
});

// ---- moderation -----------------------------------------------------------------------------------------

test("with checking on, a review waits; with it off, it shows at once", { skip }, async () => {
  await setPolicy();
  const a = await sale();
  const r = await submit(a.buyer, a.lineId);
  assert.equal(r.status, "PENDING");
  assert.equal((await reviews.loadListingReviews(a.listing.slug, true)).summary.count, 0, "not public until approved");
  await publish(r.id);
  assert.equal((await reviews.loadListingReviews(a.listing.slug, true)).summary.count, 1);
  await setPolicy({ ...POLICY, premoderate: "0" });
  const b = await sale({ shop: a.sh });
  assert.equal((await submit(b.buyer, b.lineId)).status, "PUBLISHED");
  assert.equal((await db.marketReview.findUniqueOrThrow({ where: { orderLineId: b.lineId } })).moderatedAt, null, "nobody checked it, and it says so");
  await setPolicy();
});

test("turning a review down needs a code, the writer is told the reason, and the database backs that up", { skip }, async () => {
  await setPolicy();
  const a = await sale();
  const r = await submit(a.buyer, a.lineId, { rating: 1, body: text("This was a terrible product and I am furious.") });
  // Even with the code left out of the call, the record can't be saved without one.
  await assert.rejects(reviews.moderate(by(admin), admin.id, r.id, { target: "review", action: "reject", code: null, note: null }));
  assert.equal((await reviewOf(a.lineId)).status, "PENDING", "unchanged");
  await reviews.moderate(by(admin), admin.id, r.id, { target: "review", action: "reject", code: "PERSONAL_INFORMATION", note: "A phone number in the second line" });
  const row = await reviewOf(a.lineId);
  assert.deepEqual([row.status, row.moderationCode, row.moderatedBy], ["REJECTED", "PERSONAL_INFORMATION", admin.id]);
  assert.equal(await audits("market.review.rejected", r.id), 1);
  const told = await db.notification.findFirst({ where: { userId: a.buyer.id, type: "MARKET_REVIEW_DECIDED" } });
  assert.match(told.body, /personal information/i);
  assert.doesNotMatch(told.body + told.title, /terrible|furious|rating|star|negative/i);
  const mine = (await reviews.loadBuyerReviews(a.buyer.id)).mine.find((m) => m.id === r.id);
  assert.equal(mine.reason, core.CODE_BUYER_TEXT.PERSONAL_INFORMATION);
  await rejects(reviews.moderate(by(admin), admin.id, r.id, { target: "review", action: "reject", code: "UNRELATED", note: null }), "review_changed");
  // Taking one down tells the writer why, too.
  const taken = await sale();
  const t = await submit(taken.buyer, taken.lineId);
  await publish(t.id);
  await reviews.moderate(by(admin), admin.id, t.id, { target: "review", action: "remove", code: "FALSE_OR_MISLEADING", note: null });
  const toldTaken = await db.notification.findFirst({ where: { userId: taken.buyer.id, type: "MARKET_REVIEW_DECIDED" }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
  assert.match(toldTaken.title, /taken down/i);
  assert.match(toldTaken.body, /false or misleading/i);
  // Only a review that is showing can be taken down, and only one that is waiting can be approved or turned down.
  const b = await sale();
  const w = await submit(b.buyer, b.lineId);
  await rejects(reviews.moderate(by(admin), admin.id, w.id, { target: "review", action: "remove", code: "UNRELATED", note: null }), "review_changed");
  await publish(w.id);
  await rejects(publish(w.id), "review_changed");
  await rejects(reviews.moderate(by(admin), admin.id, w.id, { target: "review", action: "reject", code: "UNRELATED", note: null }), "review_changed");
});

test("the queue is oldest first whatever the ratings are, and carries no rating", { skip }, async () => {
  await setPolicy();
  await drain();
  const s = await shop();
  const made = [];
  for (const rating of [5, 1, 3, 2, 4, 1]) {
    const a = await sale({ shop: s });
    made.push({ id: (await submit(a.buyer, a.lineId, { rating })).id, rating });
    await new Promise((r) => setTimeout(r, 15));
  }
  const queue = await reviews.loadAdminQueue(admin.id);
  const mine = queue.items.filter((i) => i.seller.id === s.seller.id);
  assert.deepEqual(mine.map((i) => i.id), made.map((m) => m.id), "arrival order, not rating order");
  for (const item of queue.items) assert.equal("rating" in item, false);
  assert.doesNotMatch(JSON.stringify(queue.items), /"rating"|stars?"/i);
  // The same order for any admin, and nothing a caller passes changes it.
  const again = (await reviews.loadAdminQueue(admin2.id)).items.filter((i) => i.seller.id === s.seller.id);
  assert.deepEqual(again.map((i) => i.id), mine.map((i) => i.id));
  assert.equal(reviews.loadAdminQueue.length <= 1, true, "no sort or filter argument");
});

test("rejection rates by star rating come from the reviews an admin decided on", { skip }, async () => {
  await setPolicy();
  const before = await reviews.loadRejectionRates();
  const s = await shop();
  const plan = [[1, "approve"], [1, "approve"], [1, "reject"], [1, "reject"], [5, "approve"], [5, "approve"], [5, "approve"], [5, "reject"], [3, "approve"]];
  for (const [rating, action] of plan) {
    const a = await sale({ shop: s });
    const r = await submit(a.buyer, a.lineId, { rating });
    await reviews.moderate(by(admin), admin.id, r.id, { target: "review", action, code: action === "reject" ? "UNRELATED" : null, note: null });
  }
  // One that is published and then taken down counts as turned down. One nobody has decided on counts for nothing.
  const down = await sale({ shop: s });
  const d = await submit(down.buyer, down.lineId, { rating: 3 });
  await publish(d.id);
  await reviews.moderate(by(admin), admin.id, d.id, { target: "review", action: "remove", code: "SUSPECTED_FAKE", note: null });
  const waiting = await sale({ shop: s });
  await submit(waiting.buyer, waiting.lineId, { rating: 2 });
  await setPolicy({ ...POLICY, premoderate: "0" });
  const unchecked = await sale({ shop: s });
  assert.equal((await submit(unchecked.buyer, unchecked.lineId, { rating: 2 })).status, "PUBLISHED");
  await setPolicy();
  const after = await reviews.loadRejectionRates();
  const delta = (n) => ({ decided: after[n].decided - before[n].decided, rejected: after[n].rejected - before[n].rejected });
  assert.deepEqual(delta(0), { decided: 4, rejected: 2 });
  assert.deepEqual(delta(1), { decided: 0, rejected: 0 });
  assert.deepEqual(delta(2), { decided: 2, rejected: 1 });
  assert.deepEqual(delta(4), { decided: 4, rejected: 1 });
  assert.equal(after.length, 5);
  for (const r of after) assert.equal(r.percent, r.decided === 0 ? null : Math.round((r.rejected * 1000) / r.decided) / 10);
});

test("an admin can't decide about their own shop's reviews or a review they wrote", { skip }, async () => {
  await setPolicy();
  await drain();
  const s = await shop();
  await db.sellerMember.create({ data: { sellerId: s.seller.id, userId: admin.id, role: "STAFF" } });
  const a = await sale({ shop: s });
  const r = await submit(a.buyer, a.lineId);
  await rejects(reviews.moderate(by(admin), admin.id, r.id, { target: "review", action: "approve", code: null, note: null }), "review_own_shop");
  assert.equal((await reviewOf(a.lineId)).status, "PENDING");
  assert.equal((await reviews.loadAdminQueue(admin.id)).items.find((i) => i.id === r.id).blocked, true);
  assert.equal((await reviews.loadAdminQueue(admin2.id)).items.find((i) => i.id === r.id).blocked, false);
  await reviews.moderate(by(admin2), admin2.id, r.id, { target: "review", action: "approve", code: null, note: null });
  assert.equal((await reviewOf(a.lineId)).status, "PUBLISHED");
  // The same goes for a shop's reply and a shop's report about their own shop.
  const b = await sale({ shop: s });
  const rb = await submit(b.buyer, b.lineId);
  await reviews.moderate(by(admin2), admin2.id, rb.id, { target: "review", action: "approve", code: null, note: null });
  await reviews.replyToReview({ userId: s.owner.id, email: null, sellerId: s.seller.id, ip: null }, rb.id, { body: "Thanks for the kind words." });
  await reviews.reportReview({ userId: s.owner.id, email: null, sellerId: s.seller.id, ip: null }, rb.id, { reason: "UNRELATED" });
  const reply = await db.marketReviewReply.findUniqueOrThrow({ where: { reviewId: rb.id } });
  const report = await db.marketReviewReport.findFirstOrThrow({ where: { reviewId: rb.id } });
  await rejects(reviews.moderate(by(admin), admin.id, reply.id, { target: "reply", action: "approve", code: null, note: null }), "review_own_shop");
  await rejects(reviews.moderate(by(admin), admin.id, report.id, { target: "report", action: "dismiss", code: null, note: "Fine" }), "review_own_shop");
  assert.equal((await db.marketReviewReply.findUniqueOrThrow({ where: { id: reply.id } })).status, "PENDING");
  assert.equal((await db.marketReviewReport.findUniqueOrThrow({ where: { id: report.id } })).status, "OPEN");
  // Their own review of something somebody else sold.
  const other = await sale({ who: admin2 });
  const mine = await submit(admin2, other.lineId);
  await rejects(reviews.moderate(by(admin2), admin2.id, mine.id, { target: "review", action: "approve", code: null, note: null }), "review_own_shop");
});

// ---- what the public sees -----------------------------------------------------------------------------------

test("averages count published reviews only, say how many, and a listing with none has no rating", { skip }, async () => {
  await setPolicy();
  const s = await shop();
  const a = await sale({ shop: s });
  const none = await reviews.loadListingReviews(a.listing.slug, true);
  assert.deepEqual([none.summary.count, none.summary.average], [0, null]);
  assert.equal(core.summaryText(none.summary), "No reviews yet");
  assert.equal("aggregateRating" in core.withAggregateRating({ "@type": "Product" }, none.summary), false);
  const buyers = [];
  for (const [rating, fate] of [[5, "approve"], [4, "approve"], [1, "reject"], [1, "pending"], [2, "remove"], [3, "approve"]]) {
    const l = await sale({ shop: s, listing: a.listing });
    const r = await submit(l.buyer, l.lineId, { rating });
    buyers.push(r.id);
    if (fate === "approve") await publish(r.id);
    if (fate === "reject") await reviews.moderate(by(admin), admin.id, r.id, { target: "review", action: "reject", code: "ABUSIVE_OR_OBSCENE", note: null });
    if (fate === "remove") {
      await publish(r.id);
      await reviews.moderate(by(admin), admin.id, r.id, { target: "review", action: "remove", code: "FALSE_OR_MISLEADING", note: null });
    }
  }
  const page = await reviews.loadListingReviews(a.listing.slug, true);
  assert.deepEqual([page.summary.count, page.summary.average], [3, 4]);
  assert.equal(core.summaryText(page.summary), "4.0 out of 5 from 3 reviews");
  assert.equal(page.reviews.length, 3);
  assert.deepEqual(core.withAggregateRating({}, page.summary).aggregateRating, { "@type": "AggregateRating", ratingValue: "4.0", reviewCount: 3, bestRating: "5", worstRating: "1" });
  const seller = await reviews.loadSellerReviews(s.seller.slug, true);
  assert.equal(seller.summary.count, 3);
  assert.ok(seller.reviews.every((r) => r.listing && r.listing.slug === a.listing.slug));
  // Newest first, never by stars.
  const times = page.reviews.map((r) => r.createdAt);
  assert.deepEqual(times, [...times].sort().reverse());
  for (const r of page.reviews) assert.deepEqual(Object.keys(r).sort(), ["author", "body", "createdAt", "edited", "id", "listing", "rating", "reply", "title"]);
});

test("a review from a simulated order is public on Preview only", { skip }, async () => {
  await setPolicy();
  const a = await sale({ simulated: true });
  const real = await sale({ shop: a.sh, listing: a.listing, simulated: false });
  await publish((await submit(a.buyer, a.lineId, { rating: 2 })).id);
  await publish((await submit(real.buyer, real.lineId, { rating: 4 })).id);
  flags.env = "preview";
  assert.equal((await reviews.loadListingReviews(a.listing.slug, true)).summary.count, 2);
  for (const env of ["production", "development", null]) {
    flags.env = env;
    const page = await reviews.loadListingReviews(a.listing.slug, true);
    assert.deepEqual([page.summary.count, page.summary.average, page.reviews.length], [1, 4, 1], String(env));
    assert.equal((await reviews.loadSellerReviews(a.sh.seller.slug, true)).summary.count, 1, String(env));
    assert.equal((await reviews.loadShopReviews(a.sh.seller.id, 1)).rows.length, 1, "the shop's own page follows the same rule: " + String(env));
  }
  flags.env = "preview";
});

test("a listing the public can't see has no reviews page, and test shops stay hidden from the public", { skip }, async () => {
  await setPolicy();
  const a = await sale();
  await db.marketListing.update({ where: { id: a.listing.id }, data: { status: "UNPUBLISHED" } });
  assert.equal(await reviews.loadListingReviews(a.listing.slug, true), null);
  assert.equal(await reviews.loadListingReviews("no-such-listing", true), null);
  await db.marketListing.update({ where: { id: a.listing.id }, data: { status: "APPROVED" } });
  await db.seller.update({ where: { id: a.sh.seller.id }, data: { isTest: true } });
  assert.equal(await reviews.loadListingReviews(a.listing.slug, false), null);
  assert.notEqual(await reviews.loadListingReviews(a.listing.slug, true), null);
});

// ---- editing --------------------------------------------------------------------------------------------------

test("a buyer can change a review once, inside the window, and it is checked again", { skip }, async () => {
  await setPolicy();
  const a = await sale();
  const r = await submit(a.buyer, a.lineId, { rating: 2 });
  await publish(r.id);
  const edit = (over = {}, opts = {}) => reviews.editReview({ id: a.buyer.id, email: a.buyer.email }, r.id, { rating: 4, body: text("Changed my mind."), ...over }, { ...ip, ...opts });
  await rejects(reviews.editReview({ id: (await user()).id, email: null }, r.id, { rating: 4, body: text() }, ip), "review_not_found");
  await rejects(edit({ body: "see www.spam.example for more" }), "review_invalid");
  assert.equal((await reviewOf(a.lineId)).editedAt, null);
  const results = await Promise.allSettled([edit(), edit({ rating: 5 }), edit({ rating: 3 })]);
  assert.equal(results.filter((x) => x.status === "fulfilled").length, 1, "only one of them gets through");
  const row = await reviewOf(a.lineId);
  assert.equal(row.status, "PENDING", "back to the queue");
  assert.notEqual(row.editedAt, null);
  assert.equal((await reviews.loadListingReviews(a.listing.slug, true)).summary.count, 0, "off the page until checked again");
  assert.equal(row.moderationCode, null);
  await rejects(edit({ rating: 1 }), "review_not_editable");
  assert.equal(await audits("market.review.edited", r.id), 1);
  // After the window nobody can.
  const late = await sale();
  const l = await submit(late.buyer, late.lineId);
  await rejects(reviews.editReview({ id: late.buyer.id, email: null }, l.id, { rating: 3, body: text() }, { ...ip, now: new Date(Date.now() + 15 * DAY) }), "review_not_editable");
  await setPolicy({ ...POLICY, editWindowDays: "0" });
  await rejects(reviews.editReview({ id: late.buyer.id, email: null }, l.id, { rating: 3, body: text() }, ip), "review_not_editable");
  await setPolicy({ ...POLICY, premoderate: "0" });
  const free = await sale();
  const f = await submit(free.buyer, free.lineId);
  assert.equal((await reviews.editReview({ id: free.buyer.id, email: null }, f.id, { rating: 3, body: text() }, ip)).status, "PUBLISHED", "no checking, no wait");
  await setPolicy();
});

test("a review that was turned down can be fixed once, and one taken down can't be changed", { skip }, async () => {
  await setPolicy();
  const a = await sale();
  const r = await submit(a.buyer, a.lineId, { body: text("Call me on 555 0100.") });
  await reviews.moderate(by(admin), admin.id, r.id, { target: "review", action: "reject", code: "PERSONAL_INFORMATION", note: null });
  assert.equal((await reviews.editReview({ id: a.buyer.id, email: null }, r.id, { rating: 5, body: text() }, ip)).status, "PENDING");
  await publish(r.id);
  await reviews.moderate(by(admin), admin.id, r.id, { target: "review", action: "remove", code: "UNRELATED", note: null });
  await rejects(reviews.editReview({ id: a.buyer.id, email: null }, r.id, { rating: 5, body: text("Again.") }, ip), "review_not_editable");
});

// ---- replies and reports -------------------------------------------------------------------------------------------

test("a shop gets one reply to a review of its own, checked first, and only when replies are on", { skip }, async () => {
  await setPolicy();
  const a = await sale(), other = await shop();
  const r = await submit(a.buyer, a.lineId);
  const actor = (s) => ({ userId: s.owner.id, email: s.owner.email, sellerId: s.seller.id, ip: "1.2.3.4" });
  await rejects(reviews.replyToReview(actor(a.sh), r.id, { body: "Thanks for the review." }), "review_not_found");
  await publish(r.id);
  await rejects(reviews.replyToReview(actor(other), r.id, { body: "Thanks for the review." }), "review_not_found");
  await rejects(reviews.replyToReview(actor(a.sh), r.id, { body: "Please see www.shop.example" }), "reply_invalid");
  await setPolicy({ ...POLICY, sellerReply: null });
  await rejects(reviews.replyToReview(actor(a.sh), r.id, { body: "Thanks for the review." }), "replies_off");
  await setPolicy({ ...POLICY, sellerReply: "0" });
  await rejects(reviews.replyToReview(actor(a.sh), r.id, { body: "Thanks for the review." }), "replies_off");
  await setPolicy();
  const results = await Promise.allSettled([1, 2, 3].map((i) => reviews.replyToReview(actor(a.sh), r.id, { body: "Thank you, number " + i })));
  assert.equal(results.filter((x) => x.status === "fulfilled").length, 1);
  for (const x of results.filter((y) => y.status === "rejected")) assert.equal(x.reason.code, "reply_exists");
  const reply = await db.marketReviewReply.findUniqueOrThrow({ where: { reviewId: r.id } });
  assert.equal(reply.status, "PENDING");
  assert.equal((await reviews.loadListingReviews(a.listing.slug, true)).reviews[0].reply, null, "not shown until checked");
  await reviews.moderate(by(admin), admin.id, reply.id, { target: "reply", action: "approve", code: null, note: null });
  assert.match((await reviews.loadListingReviews(a.listing.slug, true)).reviews[0].reply.body, /^Thank you, number/);
  const shopView = await reviews.loadShopReviews(a.sh.seller.id, 1);
  assert.equal(shopView.rows[0].reply.status, "PUBLISHED");
  assert.equal(await audits("market.review.reply_approved", reply.id), 1);
  // A reply turned down says why and stays hidden.
  const b = await sale({ shop: a.sh, listing: a.listing });
  const r2 = await submit(b.buyer, b.lineId);
  await publish(r2.id);
  await reviews.replyToReview(actor(a.sh), r2.id, { body: "You are all fools." });
  const reply2 = await db.marketReviewReply.findUniqueOrThrow({ where: { reviewId: r2.id } });
  await reviews.moderate(by(admin), admin.id, reply2.id, { target: "reply", action: "reject", code: "ABUSIVE_OR_OBSCENE", note: null });
  const rows = (await reviews.loadShopReviews(a.sh.seller.id, 1)).rows;
  assert.equal(rows.find((x) => x.id === r2.id).reply.reason, core.CODE_BUYER_TEXT.ABUSIVE_OR_OBSCENE);
  assert.equal((await reviews.loadListingReviews(a.listing.slug, true)).reviews.find((x) => x.id === r2.id).reply, null);
});

test("a shop can report a review once, and a report can't hide it: an admin decides", { skip }, async () => {
  await setPolicy();
  await drain();
  const a = await sale();
  const r = await submit(a.buyer, a.lineId, { rating: 1, body: text("Honestly the worst.") });
  await publish(r.id);
  const actor = { userId: a.sh.owner.id, email: a.sh.owner.email, sellerId: a.sh.seller.id, ip: "1.2.3.4" };
  await rejects(reviews.reportReview(actor, r.id, { reason: "NEGATIVE" }), "report_invalid");
  await rejects(reviews.reportReview({ ...actor, sellerId: (await shop()).seller.id }, r.id, { reason: "SUSPECTED_FAKE" }), "review_not_found");
  await reviews.reportReview(actor, r.id, { reason: "SUSPECTED_FAKE", note: "No order from this person that we remember" });
  await rejects(reviews.reportReview(actor, r.id, { reason: "UNRELATED" }), "report_exists");
  assert.equal((await reviewOf(a.lineId)).status, "PUBLISHED", "reporting hides nothing");
  assert.equal((await reviews.loadListingReviews(a.listing.slug, true)).summary.count, 1);
  assert.equal((await reviews.loadShopReviews(a.sh.seller.id, 1)).rows[0].reported, true);
  assert.ok((await db.notification.count({ where: { userId: admin.id, type: "MARKET_REVIEW_REPORTED" } })) >= 1, "admins hear about it");
  const item = (await reviews.loadAdminQueue(admin.id)).items.find((i) => i.kind === "report" && i.seller.id === a.sh.seller.id);
  assert.equal(item.reportReason, "Suspected fake");
  assert.equal("rating" in item, false);
  const report = await db.marketReviewReport.findFirstOrThrow({ where: { reviewId: r.id } });
  await reviews.moderate(by(admin), admin.id, report.id, { target: "report", action: "dismiss", code: null, note: "Looks real" });
  assert.equal((await db.marketReviewReport.findUniqueOrThrow({ where: { id: report.id } })).status, "DISMISSED");
  assert.equal((await reviewOf(a.lineId)).status, "PUBLISHED");
  // A second shop report on another review, upheld: the review comes down with the code, and the report closes.
  const b = await sale({ shop: a.sh });
  const r2 = await submit(b.buyer, b.lineId);
  await publish(r2.id);
  await reviews.reportReview(actor, r2.id, { reason: "FALSE_OR_MISLEADING" });
  const rep2 = await db.marketReviewReport.findFirstOrThrow({ where: { reviewId: r2.id } });
  await reviews.moderate(by(admin), admin.id, rep2.id, { target: "report", action: "remove", code: "FALSE_OR_MISLEADING", note: null });
  const down = await reviewOf(b.lineId);
  assert.deepEqual([down.status, down.moderationCode], ["REMOVED", "FALSE_OR_MISLEADING"]);
  assert.equal((await db.marketReviewReport.findUniqueOrThrow({ where: { id: rep2.id } })).status, "ACTIONED");
  await rejects(reviews.moderate(by(admin), admin.id, rep2.id, { target: "report", action: "dismiss", code: null, note: "again" }), "review_changed");
  assert.ok((await db.notification.count({ where: { userId: a.sh.owner.id, type: "MARKET_REVIEW_DECIDED" } })) >= 2, "the shop is told both times");
});

// ---- the routes ---------------------------------------------------------------------------------------------------

async function call(file, { as = null, id, method = "GET", body, query = {} } = {}) {
  who.session = as;
  const handler = loadServer("src/pages/api/" + file + ".ts", base).default;
  const res = { code: 200, headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; }, json(x) { this.body = JSON.parse(JSON.stringify(x)); return this; } };
  await quiet(() => handler({ method, query: { ...(id ? { id } : {}), ...query }, body, headers: { "x-forwarded-for": "10.0.0." + rnd() }, socket: {} }, res));
  return res;
}
const sess = (u, extra = {}) => ({ id: u.id, email: u.email, adminRole: "NONE", ...extra });

test("the routes check who is asking and what the switch says", { skip }, async () => {
  await setPolicy();
  const a = await sale();
  const buyer = sess(a.buyer);
  assert.equal((await call("market/reviews/index", { method: "POST", body: { lineId: a.lineId, rating: 5, body: text() } })).code, 401);
  const posted = await call("market/reviews/index", { as: buyer, method: "POST", body: { lineId: a.lineId, rating: 5, body: text() } });
  assert.equal(posted.code, 201);
  assert.equal((await call("market/reviews/index", { as: buyer, method: "POST", body: { lineId: a.lineId, rating: 5, body: text() } })).code, 409);
  assert.equal((await call("market/reviews/index", { as: buyer, method: "POST", body: { rating: 5, body: text() } })).code, 400);
  assert.equal((await call("market/reviews/index", { as: buyer, method: "DELETE" })).code, 405);
  assert.equal((await call("market/reviews/index", { as: buyer })).body.mine.length, 1);
  assert.equal((await call("market/reviews/[id]", { as: sess(await user()), id: posted.body.id, method: "PATCH", body: { rating: 3, body: text() } })).code, 404);
  assert.equal((await call("market/reviews/[id]", { as: buyer, id: posted.body.id, method: "PATCH", body: { rating: 3, body: text("Updated") } })).code, 200);
  flags.on = false;
  assert.equal((await call("market/reviews/index", { as: buyer })).code, 404, "the switch");
  assert.equal((await call("market/listings/[id]/reviews", { id: a.listing.slug })).code, 404);
  flags.on = true;
  await setPolicy({ ...POLICY, windowDays: null });
  assert.equal((await call("market/reviews/index", { as: buyer })).code, 404, "a policy value");
  assert.equal((await call("market/listings/[id]/reviews", { id: a.listing.slug })).code, 404);
  await setPolicy();
  const pub = await call("market/listings/[id]/reviews", { id: a.listing.slug });
  assert.equal(pub.code, 200);
  assert.equal(pub.body.summary.count, 0, "still waiting for a check");
  assert.doesNotMatch(JSON.stringify(pub.body), new RegExp(a.buyer.id), "no account ids");
});

test("only owners and managers of the shop can reply or report, and only admins can decide", { skip }, async () => {
  await setPolicy();
  await drain();
  const a = await sale(), staff = await user(), outsider = await user();
  await db.sellerMember.create({ data: { sellerId: a.sh.seller.id, userId: staff.id, role: "STAFF" } });
  const r = await submit(a.buyer, a.lineId);
  await publish(r.id);
  const owner = sess(a.sh.owner);
  assert.equal((await call("market/seller/reviews/[id]/reply", { as: sess(staff), id: r.id, method: "POST", body: { body: "Thanks!" } })).code, 403);
  assert.equal((await call("market/seller/reviews/[id]/report", { as: sess(staff), id: r.id, method: "POST", body: { reason: "UNRELATED" } })).code, 403);
  assert.equal((await call("market/seller/reviews/[id]/reply", { as: sess(outsider), id: r.id, method: "POST", body: { body: "Thanks!" } })).code, 404);
  assert.equal((await call("market/seller/reviews/index", { as: sess(staff) })).code, 200, "the team can read them");
  assert.equal((await call("market/seller/reviews/index", { as: sess(outsider) })).code, 404);
  assert.equal((await call("market/seller/reviews/[id]/reply", { as: owner, id: r.id, method: "POST", body: { body: "Thanks!" } })).code, 201);
  assert.equal((await call("market/seller/reviews/[id]/report", { as: owner, id: r.id, method: "POST", body: { reason: "UNRELATED" } })).code, 201);
  for (const method of ["PATCH", "DELETE", "PUT"]) assert.equal((await call("market/seller/reviews/[id]/reply", { as: owner, id: r.id, method, body: { body: "x" } })).code, 405, method);
  assert.equal((await call("market/seller/reviews/[id]/report", { as: owner, id: r.id, method: "DELETE" })).code, 405);
  // The admin side.
  const item = (await reviews.loadAdminQueue(admin.id)).items.find((i) => i.kind === "reply" && i.seller.id === a.sh.seller.id);
  const moderate = (as, body, id = item.id) => call("admin/market/reviews/[id]/moderate", { as, id, method: "POST", body });
  assert.equal((await moderate(null, { target: "reply", action: "approve" })).code, 403);
  assert.equal((await moderate(sess(a.buyer), { target: "reply", action: "approve" })).code, 403);
  assert.equal((await moderate(sess(admin, { adminRole: "ADMIN" }), { target: "reply", action: "reject" })).code, 400, "no code");
  assert.equal((await moderate(sess(admin, { adminRole: "ADMIN" }), { target: "reply", action: "reject", code: "NEGATIVE" })).code, 400);
  assert.equal((await moderate(sess(admin, { adminRole: "ADMIN" }), { target: "reply", action: "reject", code: "UNRELATED", sort: "rating" })).code, 400);
  assert.equal((await moderate(sess(admin, { adminRole: "ADMIN" }), { target: "reply", action: "approve" })).code, 200);
  const list = await call("admin/market/reviews/index", { as: sess(admin, { adminRole: "ADMIN" }), query: { sort: "rating", rating: "1" } });
  assert.equal(list.code, 200);
  assert.deepEqual(list.body.items.map((i) => i.id), (await reviews.loadAdminQueue(admin.id)).items.map((i) => i.id), "query strings change nothing");
  assert.equal((await call("admin/market/reviews/index", { as: sess(a.buyer) })).code, 403);
});

// ---- deleting an account --------------------------------------------------------------------------------------------

test("when an account is deleted, its review and reply stay and the line stays reviewed", { skip }, async () => {
  await setPolicy();
  const a = await sale();
  const r = await submit(a.buyer, a.lineId);
  await publish(r.id);
  // An account that wrote a review but placed no order of its own can be deleted. (Buyers with orders can't: orders keep their buyer.)
  const writer = await user();
  const b = await sale();
  const second = await db.marketReview.create({ data: { orderLineId: b.lineId, listingId: b.listing.id, sellerId: b.sh.seller.id, authorUserId: writer.id, authorLabel: "Wren D.", rating: 4, body: "Good", status: "PUBLISHED", windowDays: 90, premoderated: false } });
  const manager = await user();
  await db.sellerMember.create({ data: { sellerId: b.sh.seller.id, userId: manager.id, role: "MANAGER" } });
  const reply = await db.marketReviewReply.create({ data: { reviewId: second.id, sellerId: b.sh.seller.id, authorUserId: manager.id, body: "Thank you", status: "PUBLISHED" } });
  await db.user.delete({ where: { id: writer.id } });
  await db.user.delete({ where: { id: manager.id } });
  const kept = await db.marketReview.findUniqueOrThrow({ where: { id: second.id } });
  assert.deepEqual([kept.authorUserId, kept.authorLabel, kept.status, kept.orderLineId], [null, "Wren D.", "PUBLISHED", b.lineId]);
  assert.equal((await db.marketReviewReply.findUniqueOrThrow({ where: { id: reply.id } })).authorUserId, null);
  // The line is still taken: nobody can review it again.
  await assert.rejects(db.marketReview.create({ data: { orderLineId: b.lineId, listingId: b.listing.id, sellerId: b.sh.seller.id, authorUserId: null, authorLabel: "X", rating: 1, body: "Again", windowDays: 90, premoderated: false } }), (err) => err.code === "P2002");
  await rejects(submit(b.buyer, b.lineId), "review_exists");
  assert.equal((await reviews.loadListingReviews(b.listing.slug, true)).summary.count, 1, "it still counts and shows");
  assert.equal((await reviews.loadListingReviews(b.listing.slug, true)).reviews[0].author, "Wren D.");
  // Deleting the order's own buyer is refused by the order, as it was before reviews.
  await assert.rejects(db.user.delete({ where: { id: a.buyer.id } }), (err) => err.code === "P2003");
});

// ---- the request --------------------------------------------------------------------------------------------------------

const asked = (lineId) => db.marketNotification.findMany({ where: { kind: "BUYER_REVIEW_REQUEST", ref: lineId } });
const noticed = (userId) => db.notification.findMany({ where: { userId, type: "MARKET_REVIEW_REQUEST" } });
const run = (over = {}) => quiet(() => requests.requestReviews({ limit: 1000, ...over }));

test("every buyer who can review is asked once per line, however many runs overlap, and the email links without offering anything", { skip }, async () => {
  await setPolicy();
  mails.length = 0;
  const delivered = await sale(), refunded = await sale({ status: "REFUNDED", refundedCents: 5000, deliveredAt: new Date(Date.now() - DAY) });
  const visit = await sale({ type: "SERVICE", status: "PAID", deliveredAt: null, booking: { status: "COMPLETED", completedAt: new Date(Date.now() - 3_600_000) } });
  const shipped = await sale({ status: "SHIPPED", deliveredAt: null }), canceled = await sale({ status: "CANCELED", deliveredAt: null }), unfinished = await sale({ type: "SERVICE", status: "PAID", deliveredAt: null, booking: { status: "CONFIRMED" } });
  const unpaid = await sale({ paid: false });
  const runs = await Promise.all([run(), run(), run(), run()]);
  assert.ok(runs.reduce((n, r) => n + r.asked, 0) >= 3, "the three that can be reviewed were asked");
  assert.equal(runs.reduce((n, r) => n + r.failed, 0), 0, "losing the race to ask is not a failure");
  for (const a of [delivered, refunded, visit]) {
    assert.equal((await asked(a.lineId)).length, 1, "one saved email");
    assert.equal((await noticed(a.buyer.id)).length, 1, "one notice on the site");
    assert.equal(await db.marketReviewRequest.count({ where: { orderLineId: a.lineId } }), 1);
    assert.equal((await db.marketReviewRequest.findUniqueOrThrow({ where: { orderLineId: a.lineId } })).windowDays, 90);
  }
  for (const a of [shipped, canceled, unfinished, unpaid]) {
    assert.equal((await asked(a.lineId)).length + (await noticed(a.buyer.id)).length, 0, "not reviewable, so not asked");
    assert.equal(await db.marketReviewRequest.count({ where: { orderLineId: a.lineId } }), 0);
  }
  await run();
  await run();
  for (const a of [delivered, refunded, visit]) {
    assert.equal((await asked(a.lineId)).length, 1);
    assert.equal((await noticed(a.buyer.id)).length, 1);
  }
  const sent = mails.filter((m) => [delivered, refunded, visit].some((a) => a.buyer.email === m.to));
  assert.equal(sent.length, 3, "one email each");
  const mail = sent.find((m) => m.to === delivered.buyer.email);
  assert.match(mail.subject, /Tell other buyers how it went/);
  assert.match(mail.text, new RegExp("/account/market-reviews\\?line=" + delivered.lineId));
  assert.doesNotMatch(mail.text + mail.html + mail.subject, /discount|coupon|reward|free|gift|points|in exchange|\$\d|\u2014|escrow/i);
  assert.doesNotMatch(mail.text, /Lane|Street|address/i);
  const notice = (await noticed(delivered.buyer.id))[0];
  assert.equal(notice.link, "/account/market-reviews?line=" + delivered.lineId);
  assert.doesNotMatch(notice.title + notice.body, /discount|coupon|reward|free|gift|points|in exchange|\$\d/i);
});

test("a person who works for the shop is not asked, a reviewed line is not asked again, and the window decides who is asked", { skip }, async () => {
  await setPolicy();
  const s = await shop(), staff = await user();
  await db.sellerMember.create({ data: { sellerId: s.seller.id, userId: staff.id, role: "STAFF" } });
  const own = await sale({ shop: s, who: staff });
  const done = await sale();
  await submit(done.buyer, done.lineId);
  const old = await sale({ deliveredAt: new Date(Date.now() - 91 * DAY) });
  const edge = await sale({ deliveredAt: new Date(Date.now() - 89 * DAY) });
  await run();
  assert.equal((await asked(own.lineId)).length + (await noticed(staff.id)).length, 0);
  assert.equal((await db.marketReviewRequest.findUniqueOrThrow({ where: { orderLineId: own.lineId } })).skipped, true, "marked, so it isn't looked at again");
  assert.equal((await asked(done.lineId)).length, 0);
  assert.equal((await asked(old.lineId)).length, 0, "too late");
  assert.equal((await asked(edge.lineId)).length, 1, "still open");
});

test("asking about a line checks it again, and old lines never crowd out newer ones", { skip }, async () => {
  await setPolicy();
  await run();
  const now = new Date();
  const reviewed = await sale(), shipped = await sale({ status: "SHIPPED", deliveredAt: null }), fresh = await sale();
  await submit(reviewed.buyer, reviewed.lineId);
  assert.equal(await requests.askAboutLine(reviewed.lineId, 90, now), false, "already reviewed");
  assert.equal(await requests.askAboutLine(shipped.lineId, 90, now), false, "not delivered");
  assert.equal(await requests.askAboutLine(fresh.lineId, 90, new Date(now.getTime() + 100 * DAY)), false, "window over");
  assert.equal(await db.marketReviewRequest.count({ where: { orderLineId: { in: [reviewed.lineId, shipped.lineId, fresh.lineId] } } }), 0);
  assert.equal(await requests.askAboutLine(fresh.lineId, 90, now), true);
  assert.equal(await requests.askAboutLine(fresh.lineId, 90, now), false, "the second ask finds the first");
  const old = [];
  for (let i = 0; i < 3; i++) old.push(await sale({ deliveredAt: new Date(Date.now() - (100 + i) * DAY) }));
  const newest = await sale();
  const report = await run({ limit: 2 });
  assert.equal(report.asked, 1, "the line that can still be reviewed isn't kept waiting behind ones that can't");
  assert.equal((await asked(newest.lineId)).length, 1);
  for (const o of old) assert.equal((await asked(o.lineId)).length, 0);
});

test("a review request email goes out only while it's still true", { skip }, async () => {
  await setPolicy();
  const a = await sale();
  await run();
  assert.equal((await asked(a.lineId)).length, 1);
  // The buyer writes the review before the email is sent (say it failed the first time): it's closed without being sent.
  mails.length = 0;
  await db.marketNotification.updateMany({ where: { kind: "BUYER_REVIEW_REQUEST", ref: a.lineId }, data: { sentAt: null, attempts: 0, nextAttemptAt: new Date(), lastError: null } });
  await submit(a.buyer, a.lineId);
  const order = loadServer("src/lib/market/order-notify.ts", base);
  const report = await quiet(() => order.sendPendingMarketNotifications({ kinds: ["BUYER_REVIEW_REQUEST"], limit: 1000 }));
  assert.equal(mails.filter((m) => m.to === a.buyer.email).length, 0);
  assert.ok(report.sent >= 0);
  const closed = await db.marketNotification.findFirstOrThrow({ where: { kind: "BUYER_REVIEW_REQUEST", ref: a.lineId } });
  assert.notEqual(closed.sentAt, null);
  assert.equal(closed.lastError, "not_needed");
  assert.equal(await notify.reviewRequestEmail({ kind: "BUYER_ORDER_PAID", ref: a.lineId }), null, "other kinds aren't its business");
  // And not once the time to review has gone by.
  const late = await sale({ deliveredAt: new Date(Date.now() - 5 * DAY) });
  await db.marketReviewRequest.create({ data: { orderLineId: late.lineId, windowDays: 3 } });
  assert.equal(await notify.reviewRequestEmail({ kind: "BUYER_REVIEW_REQUEST", ref: late.lineId }), "not_needed");
  const open = await sale({ deliveredAt: new Date(Date.now() - 2 * DAY) });
  await db.marketReviewRequest.create({ data: { orderLineId: open.lineId, windowDays: 3 } });
  assert.equal((await notify.reviewRequestEmail({ kind: "BUYER_REVIEW_REQUEST", ref: open.lineId })).to, open.buyer.email);
  // Once reviews are switched off (no window set), a request still waiting to go out is closed without an email.
  await setPolicy({ ...POLICY, windowDays: null });
  assert.equal(await notify.reviewRequestEmail({ kind: "BUYER_REVIEW_REQUEST", ref: open.lineId }), "not_needed");
  await setPolicy();
  flags.on = false;
  assert.equal(await notify.reviewRequestEmail({ kind: "BUYER_REVIEW_REQUEST", ref: open.lineId }), "not_needed");
  flags.on = true;
  assert.equal((await notify.reviewRequestEmail({ kind: "BUYER_REVIEW_REQUEST", ref: open.lineId })).to, open.buyer.email, "and it goes out again when they are back on");
});

test("the hourly job asks for reviews even when the cases sweep fails, and never fails itself", { skip }, async () => {
  await setPolicy();
  const a = await sale();
  const report = await quiet(() => requests.tryRequestReviews({ limit: 1000 }));
  assert.ok(report && report.off === false);
  assert.equal((await asked(a.lineId)).length, 1);
  await setPolicy({ ...POLICY, windowDays: null });
  assert.deepEqual(Object.keys(await quiet(() => requests.tryRequestReviews())).sort(), ["asked", "failed", "more", "off"]);
  await setPolicy();
});

test("an admin decides on the text they read: a review edited since the queue loaded can't be approved or turned down", { skip }, async () => {
  await setPolicy();
  await drain();
  const edit = (a, id, body) => reviews.editReview({ id: a.buyer.id, email: a.buyer.email }, id, { rating: 1, body }, { ip: null });
  for (const action of ["approve", "reject"]) {
    const a = await sale();
    const r = await submit(a.buyer, a.lineId, { body: "A perfectly nice review of the item." });
    const seen = (await reviews.loadAdminQueue(admin.id)).items.find((i) => i.id === r.id);
    assert.equal(seen.body, "A perfectly nice review of the item.");
    assert.equal(typeof seen.version, "string");
    await new Promise((resolve) => setTimeout(resolve, 5));
    await edit(a, r.id, "Call this seller on 555 123 4567 he is a total idiot.");
    const input = { target: "review", action, code: action === "reject" ? "UNRELATED" : null, note: null, version: seen.version };
    await rejects(reviews.moderateAsSent(by(admin), admin.id, r.id, input), "review_changed");
    const row = await reviewOf(a.lineId);
    assert.equal(row.status, "PENDING", action + " did not go through");
    assert.equal(row.moderatedBy, null);
    assert.equal(await audits(action === "approve" ? "market.review.approved" : "market.review.rejected", r.id), 0);
    assert.equal(await db.notification.count({ where: { userId: a.buyer.id, type: "MARKET_REVIEW_DECIDED" } }), 0);
    // Reloading shows the new text and a new version, and that version works.
    const again = (await reviews.loadAdminQueue(admin.id)).items.find((i) => i.id === r.id);
    assert.match(again.body, /idiot/);
    assert.notEqual(again.version, seen.version);
    assert.equal((await reviews.moderateAsSent(by(admin), admin.id, r.id, { ...input, version: again.version })).status, action === "approve" ? "PUBLISHED" : "REJECTED");
  }
  // No version at all counts as not having read it.
  const b = await sale();
  const w = await submit(b.buyer, b.lineId);
  for (const version of [undefined, null, "", "not a date"]) await rejects(reviews.moderateAsSent(by(admin), admin.id, w.id, { target: "review", action: "approve", code: null, note: null, version }), "review_changed");
  assert.equal((await reviewOf(b.lineId)).status, "PENDING");
});

test("an admin can't dismiss or action a shop's report about a review they wrote", { skip }, async () => {
  await setPolicy();
  await drain();
  const sold = await sale({ who: admin2 });
  const mine = await submit(admin2, sold.lineId);
  await publish(mine.id);
  await reviews.reportReview({ userId: sold.sh.owner.id, email: null, sellerId: sold.sh.seller.id, ip: null }, mine.id, { reason: "UNRELATED" });
  const report = await db.marketReviewReport.findFirstOrThrow({ where: { reviewId: mine.id } });
  assert.equal((await reviews.loadAdminQueue(admin2.id)).items.find((i) => i.id === report.id).blocked, true);
  assert.equal((await reviews.loadAdminQueue(admin.id)).items.find((i) => i.id === report.id).blocked, false);
  await rejects(reviews.moderate(by(admin2), admin2.id, report.id, { target: "report", action: "dismiss", code: null, note: "Looks fine to me" }), "review_own_shop");
  await rejects(reviews.moderate(by(admin2), admin2.id, report.id, { target: "report", action: "remove", code: "UNRELATED", note: null }), "review_own_shop");
  assert.equal((await db.marketReviewReport.findUniqueOrThrow({ where: { id: report.id } })).status, "OPEN");
  assert.equal((await reviewOf(sold.lineId)).status, "PUBLISHED");
  // Another admin can.
  assert.equal((await reviews.moderate(by(admin), admin.id, report.id, { target: "report", action: "dismiss", code: null, note: "Looks fine" })).status, "DISMISSED");
});

test("the sidebar count adds up what is waiting", { skip }, async () => {
  await setPolicy();
  const before = await reviews.reviewsNeedingAdmin();
  const a = await sale();
  const r = await submit(a.buyer, a.lineId);
  assert.equal(await reviews.reviewsNeedingAdmin(), before + 1);
  await publish(r.id);
  assert.equal(await reviews.reviewsNeedingAdmin(), before);
  await reviews.replyToReview({ userId: a.sh.owner.id, email: null, sellerId: a.sh.seller.id, ip: null }, r.id, { body: "Thanks so much." });
  await reviews.reportReview({ userId: a.sh.owner.id, email: null, sellerId: a.sh.seller.id, ip: null }, r.id, { reason: "UNRELATED" });
  assert.equal(await reviews.reviewsNeedingAdmin(), before + 2);
});
