// M5f listing reports: the form's rules, duplicates, the daily limit, queue order and priority, and the promise that
// a seller never learns who reported.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadServer, loadTs } from "./_market-load.mjs";

const R = await loadTs("src/lib/market/report-rules.ts");
const errors = await loadTs("src/lib/market/errors.ts");
const root = path.resolve(new URL("../..", import.meta.url).pathname);

const at = (iso) => new Date(iso);

test("a report needs a reason, and 'something else' needs a few words", () => {
  assert.equal(R.reportInputSchema.safeParse({ reason: "UNSAFE" }).success, true);
  assert.equal(R.reportInputSchema.safeParse({ reason: "UNSAFE", details: "Sharp edges, no guard" }).success, true);
  assert.equal(R.reportInputSchema.safeParse({}).success, false);
  assert.equal(R.reportInputSchema.safeParse({ reason: "NONSENSE" }).success, false);
  assert.equal(R.reportInputSchema.safeParse({ reason: "OTHER" }).success, false);
  assert.equal(R.reportInputSchema.safeParse({ reason: "OTHER", details: "short" }).success, false);
  assert.equal(R.reportInputSchema.safeParse({ reason: "OTHER", details: "This is not what it says it is" }).success, true);
  assert.equal(R.reportInputSchema.safeParse({ reason: "UNSAFE", details: "x".repeat(R.DETAILS_MAX + 1) }).success, false);
  assert.equal(R.reportInputSchema.safeParse({ reason: "UNSAFE", reporterUserId: "someone-else" }).success, false, "the reporter is never taken from the request");
  for (const r of R.REPORT_REASONS) assert.ok(R.REASON_LABEL[r], r);
});

test("ten reports a person a day, counted per person", () => {
  assert.deepEqual([R.REPORT_LIMIT.max, R.REPORT_LIMIT.windowMs], [10, 86_400_000]);
  assert.notEqual(R.reportRateKey("u1"), R.reportRateKey("u2"));
});

test("the queue puts UNSAFE and IP claims first, and a count only matters at the threshold", () => {
  const g = (...reports) => R.rankGroup(reports.map(([reason, iso]) => ({ reason, createdAt: at(iso) })), 3);
  const order = (groups, threshold = 3) =>
    groups.map((reports, i) => ({ i, rank: R.rankGroup(reports.map(([reason, iso]) => ({ reason, createdAt: at(iso) })), threshold) })).sort((a, b) => R.compareRank(a.rank, b.rank)).map((x) => x.i);
  const old = ["MISLEADING", "2027-01-01T00:00:00Z"];
  const newer = ["MISLEADING", "2027-01-05T00:00:00Z"];
  // Oldest first when nothing else sets them apart.
  assert.deepEqual(order([[newer], [old]]), [1, 0]);
  // One urgent report beats three ordinary ones.
  assert.deepEqual(order([[old, old, old], [["UNSAFE", "2027-01-09T00:00:00Z"]]]), [1, 0]);
  assert.deepEqual(order([[old], [["IP_CLAIM", "2027-01-09T00:00:00Z"]]]), [1, 0]);
  // At the threshold, the count raises a listing above an older one that's below it.
  assert.deepEqual(order([[old], [newer, newer, newer]]), [1, 0]);
  // Below the threshold it doesn't: two reports don't jump the queue.
  assert.deepEqual(order([[old], [newer, newer]]), [0, 1]);
  assert.equal(g(old, old, old).raised, true);
  assert.equal(g(old, old).raised, false);
  assert.equal(g(["UNSAFE", "2027-01-01T00:00:00Z"]).urgent, true);
  assert.equal(g(old).urgent, false);
});

test("with no threshold set, the count never changes the order", () => {
  assert.equal(R.raisesPriority(1, null), false);
  assert.equal(R.raisesPriority(500, null), false);
  assert.equal(R.raisesPriority(3, 3), true);
  assert.equal(R.raisesPriority(2, 3), false);
  const many = ["MISLEADING", "2027-01-05T00:00:00Z"];
  const few = ["MISLEADING", "2027-01-01T00:00:00Z"];
  const a = R.rankGroup([many, many, many, many, many, many].map(([reason, iso]) => ({ reason, createdAt: at(iso) })), null);
  const b = R.rankGroup([few].map(([reason, iso]) => ({ reason, createdAt: at(iso) })), null);
  assert.ok(R.compareRank(b, a) < 0, "the older single report still comes first");
});

test("the admin screen and the owner are told plainly that this is not a DMCA process", () => {
  assert.match(R.IP_CLAIM_NOTE, /not a DMCA process/i);
  assert.doesNotMatch(R.REPORT_ACK, /escrow/i);
});

test("the admin actions need a written note", () => {
  assert.equal(R.reportActionSchema.safeParse({ action: "dismiss", resolution: "Not a problem" }).success, true);
  assert.equal(R.reportActionSchema.safeParse({ action: "dismiss" }).success, false);
  assert.equal(R.reportActionSchema.safeParse({ action: "unpublish", reason: "Sold as new, was used" }).success, true);
  assert.equal(R.reportActionSchema.safeParse({ action: "unpublish" }).success, false);
  assert.equal(R.reportActionSchema.safeParse({ action: "delete", reason: "x" }).success, false);
});

// ---- the service, against a small fake database ---------------------------------------------

function world({ policy = { configured: true, value: 3 } } = {}) {
  const state = {
    listings: [{ id: "l1", slug: "soy", title: "Soy candle", status: "APPROVED", unpublishedBy: null, sellerId: "s1", seller: { id: "s1", displayName: "Wax Co", isTest: false } }],
    sellers: [{ id: "s1", ownerUserId: "owner1", members: ["owner1", "staff1"] }, { id: "s2", ownerUserId: "owner2", members: [] }, { id: "s3", ownerUserId: "owner3", members: [] }],
    reports: [], audit: [], limiterHits: new Map(), unpublished: [], failUnique: false,
  };
  const matches = (row, where = {}) => Object.entries(where).every(([k, v]) => (v && typeof v === "object" && v.in ? v.in.includes(row[k]) : row[k] === v));
  const reportTable = {
    count: async ({ where }) => state.reports.filter((r) => matches(r, where)).length,
    create: async ({ data }) => {
      if (state.failUnique) {
        const err = new Error("dup");
        err.code = "P2002";
        Object.setPrototypeOf(err, loadedPrisma.Prisma.PrismaClientKnownRequestError.prototype);
        throw err;
      }
      const row = { id: "r" + (state.reports.length + 1), status: "OPEN", createdAt: new Date(2027, 0, state.reports.length + 1), ...data };
      state.reports.push(row);
      return { id: row.id };
    },
    findMany: async ({ where }) =>
      state.reports.filter((r) => matches(r, where)).map((r) => ({ ...r, reporter: r.reporterUserId ? { id: r.reporterUserId, name: "Pat", email: r.reporterUserId + "@example.test" } : null, listing: state.listings.find((l) => l.id === r.listingId) })),
    updateMany: async ({ where, data }) => {
      const rows = state.reports.filter((r) => matches(r, where));
      rows.forEach((r) => Object.assign(r, data));
      return { count: rows.length };
    },
  };
  const client = {
    marketListing: { findFirst: async ({ where }) => state.listings.find((l) => l.slug === where.slug && where.status === "APPROVED" && l.status === "APPROVED") ?? null, findUnique: async ({ where }) => state.listings.find((l) => l.id === where.id) ?? null },
    marketListingReport: reportTable,
    seller: {
      findUnique: async ({ where, select }) => { const s = state.sellers.find((x) => x.id === where.id); return s ? { ownerUserId: s.ownerUserId, members: s.members.filter((m) => m === select.members.where.userId).map((id) => ({ id })) } : null; },
      findMany: async ({ where }) => state.sellers.filter((s) => where.id.in.includes(s.id) && (s.ownerUserId === where.OR[0].ownerUserId || s.members.includes(where.OR[1].members.some.userId))).map((s) => ({ id: s.id })),
    },
    auditLog: { create: async ({ data }) => void state.audit.push(data) },
  };
  const db = { ...client, $transaction: async (fn) => fn(client) };
  const stubs = {
    "@/lib/db": { db },
    "@/lib/rate-limit": {
      checkRateLimit: async (key, max) => {
        const n = (state.limiterHits.get(key) ?? 0) + 1;
        state.limiterHits.set(key, n);
        return { allowed: n <= max, remaining: Math.max(0, max - n) };
      },
    },
    "@/lib/market/policy": { getPolicy: async () => policy },
    "@/lib/market/moderation": { forceUnpublish: async (by, id, reason) => { state.unpublished.push([id, reason]); state.listings.find((l) => l.id === id).status = "UNPUBLISHED"; state.listings.find((l) => l.id === id).unpublishedBy = "ADMIN"; } },
    "@/lib/market/errors": errors,
    "@/lib/auth": { authOptions: {} },
    "next-auth": { getServerSession: async () => null },
  };
  return { state, stubs };
}
let loadedPrisma;
loadedPrisma = await import("@prisma/client");

const load = (w) => loadServer("src/lib/market/reports.ts", w.stubs);
const me = { id: "u1", email: "u1@example.test" };
const ctx = { includeTestSellers: false, ip: "1.2.3.4" };
const rejects = (promise, code, status) => assert.rejects(promise, (err) => { assert.equal(err.code, code); if (status) assert.equal(err.status, status); return true; });

test("filing a report saves it with the reporter, audits it in the same transaction and thanks them", async () => {
  const w = world();
  const { submitReport } = load(w);
  const out = await submitReport(me, "soy", { reason: "UNSAFE", details: "Sharp edge" }, ctx);
  assert.equal(out.message, R.REPORT_ACK);
  assert.equal(w.state.reports.length, 1);
  assert.deepEqual([w.state.reports[0].reporterUserId, w.state.reports[0].reason, w.state.reports[0].listingId], ["u1", "UNSAFE", "l1"]);
  assert.equal(w.state.audit.length, 1);
  assert.equal(w.state.audit[0].action, "market.report.submitted");
  assert.equal(w.state.audit[0].actorId, "u1");
  assert.equal(w.state.reports[0].status, "OPEN", "nothing hides the listing");
  assert.equal(w.state.listings[0].status, "APPROVED");
});

test("the same person can't keep a second open report on one listing", async () => {
  const w = world();
  const { submitReport } = load(w);
  await submitReport(me, "soy", { reason: "UNSAFE" }, ctx);
  await rejects(submitReport(me, "soy", { reason: "MISLEADING" }, ctx), "report_duplicate", 409);
  assert.equal(w.state.reports.length, 1);
  // Someone else can report it.
  await submitReport({ id: "u2", email: "u2@example.test" }, "soy", { reason: "MISLEADING" }, ctx);
  assert.equal(w.state.reports.length, 2);
  // A report closed by an admin no longer blocks a new one.
  w.state.reports[0].status = "DISMISSED";
  await submitReport(me, "soy", { reason: "UNSAFE" }, ctx);
  assert.equal(w.state.reports.length, 3);
});

test("a race that slips past the check is caught by the database's own unique index", async () => {
  const w = world();
  const { submitReport } = load(w);
  w.state.failUnique = true;
  await rejects(submitReport(me, "soy", { reason: "UNSAFE" }, ctx), "report_duplicate", 409);
  assert.equal(w.state.audit.length, 0);
});

test("ten a day, then a plain refusal. Another person is unaffected", async () => {
  const w = world();
  const { submitReport } = load(w);
  for (let i = 0; i < 10; i++) {
    w.state.listings.push({ sellerId: "s1", id: "x" + i, slug: "item-" + i, title: "Item " + i, status: "APPROVED", seller: { id: "s1", displayName: "Wax Co", isTest: false } });
    await submitReport(me, "item-" + i, { reason: "MISLEADING" }, ctx);
  }
  w.state.listings.push({ sellerId: "s1", id: "x11", slug: "item-11", title: "Item 11", status: "APPROVED", seller: { id: "s1", displayName: "Wax Co", isTest: false } });
  await rejects(submitReport(me, "item-11", { reason: "MISLEADING" }, ctx), "report_rate_limited", 429);
  assert.equal(w.state.reports.length, 10);
  await submitReport({ id: "u2", email: "u2@example.test" }, "item-11", { reason: "MISLEADING" }, ctx);
  assert.equal(w.state.reports.length, 11);
});

test("a listing the public can't see can't be reported, and bad input never reaches the database", async () => {
  const w = world();
  const { submitReport } = load(w);
  await rejects(submitReport(me, "nope", { reason: "UNSAFE" }, ctx), "listing_not_found", 404);
  w.state.listings[0].status = "UNPUBLISHED";
  await rejects(submitReport(me, "soy", { reason: "UNSAFE" }, ctx), "listing_not_found", 404);
  w.state.listings[0].status = "APPROVED";
  await rejects(submitReport(me, "soy", { reason: "OTHER" }, ctx), "report_invalid", 400);
  await rejects(submitReport(me, "soy", { reason: "UNSAFE", reporterUserId: "u9" }, ctx), "report_invalid", 400);
  assert.equal(w.state.reports.length, 0);
});

test("the queue: grouped by listing, UNSAFE first, and no priority change without a threshold", async () => {
  const build = async (policy) => {
    const w = world({ policy });
    w.state.listings.push({ id: "l2", slug: "knife", title: "Knife", status: "APPROVED", sellerId: "s2", seller: { id: "s2", displayName: "Edge", isTest: false } }, { id: "l3", slug: "mug", title: "Mug", status: "APPROVED", sellerId: "s3", seller: { id: "s3", displayName: "Clay", isTest: false } });
    const { submitReport } = load(w);
    const user = (n) => ({ id: "u" + n, email: "u" + n + "@example.test" });
    await submitReport(user(1), "soy", { reason: "MISLEADING" }, ctx);
    await submitReport(user(2), "soy", { reason: "MISLEADING" }, ctx);
    await submitReport(user(3), "soy", { reason: "MISLEADING" }, ctx);
    await submitReport(user(4), "mug", { reason: "MISLEADING" }, ctx);
    await submitReport(user(5), "knife", { reason: "UNSAFE" }, ctx);
    return load(w).listReportGroups("a1");
  };
  const withThreshold = await build({ configured: true, value: 3 });
  assert.deepEqual(withThreshold.groups.map((g) => g.listing.slug), ["knife", "soy", "mug"]);
  assert.deepEqual(withThreshold.groups.map((g) => g.raised), [false, true, false]);
  assert.equal(withThreshold.groups[1].openCount, 3);
  assert.equal(withThreshold.threshold, 3);
  const unset = await build({ configured: false });
  assert.equal(unset.threshold, null);
  assert.deepEqual(unset.groups.map((g) => g.listing.slug), ["knife", "soy", "mug"], "urgent first, then by age; three reports changed nothing");
  assert.equal(unset.groups.every((g) => g.raised === false), true);
});

test("dismissing closes reports with a note and an audit row; it never touches the listing", async () => {
  const w = world();
  const svc = load(w);
  await svc.submitReport(me, "soy", { reason: "MISLEADING" }, ctx);
  await svc.submitReport({ id: "u2", email: "u2@example.test" }, "soy", { reason: "MISLEADING" }, ctx);
  const by = { actor: { id: "a1", email: "admin@example.test" }, ip: null };
  assert.equal(await svc.dismissReports(by, "a1", "l1", "Looks fine", "r1"), 1, "one report only");
  assert.deepEqual(w.state.reports.map((r) => r.status), ["DISMISSED", "OPEN"]);
  assert.equal(await svc.dismissReports(by, "a1", "l1", "Looks fine"), 1);
  await rejects(svc.dismissReports(by, "a1", "l1", "again"), "reports_not_open", 409);
  assert.equal(w.state.listings[0].status, "APPROVED");
  assert.equal(w.state.audit.filter((a) => a.action === "market.report.dismissed").length, 2);
  // The note is on the report, and the audit entry points to it.
  assert.equal(w.state.reports[0].resolution, "Looks fine");
  assert.doesNotMatch(JSON.stringify(w.state.audit), /Looks fine/);
  assert.equal(w.state.reports[0].resolvedBy, "a1");
});

test("taking a reported listing down goes through the normal takedown, then closes its reports", async () => {
  const w = world();
  const svc = load(w);
  await svc.submitReport(me, "soy", { reason: "UNSAFE" }, ctx);
  const by = { actor: { id: "a1", email: "admin@example.test" }, ip: null };
  assert.equal(await svc.takeDownReported(by, "a1", "l1", "Sold as safe, isn't"), 1);
  assert.deepEqual(w.state.unpublished, [["l1", "Sold as safe, isn't"]]);
  assert.equal(w.state.reports[0].status, "ACTIONED");
  assert.equal(w.state.audit.at(-1).action, "market.report.actioned");
  assert.equal(w.state.reports[0].resolution, "Taken off the shop. Sold as safe, isn't");
  assert.doesNotMatch(JSON.stringify(w.state.audit), /Sold as safe/);
  // Already off the shop by an admin: the reports close without a second takedown.
  await svc.submitReport({ id: "u2", email: "u2@example.test" }, "soy", { reason: "UNSAFE" }, ctx).catch(() => {});
  w.state.reports.push({ id: "r9", listingId: "l1", reporterUserId: "u3", reason: "UNSAFE", status: "OPEN", createdAt: new Date() });
  assert.equal(await svc.takeDownReported(by, "a1", "l1", "Already down"), 1);
  assert.equal(w.state.unpublished.length, 1);
  // A draft isn't on the shop: dismiss instead.
  w.state.listings[0].status = "DRAFT";
  await rejects(svc.takeDownReported(by, "a1", "l1", "x"), "listing_not_live", 409);
});

test("an admin who owns or works for the shop can't act on its reports and doesn't see who sent them", async () => {
  const w = world();
  const svc = load(w);
  await svc.submitReport(me, "soy", { reason: "UNSAFE" }, ctx);
  for (const id of ["owner1", "staff1"]) {
    const by = { actor: { id, email: id + "@example.test" }, ip: null };
    await rejects(svc.dismissReports(by, id, "l1", "Looks fine"), "report_self", 403);
    await rejects(svc.takeDownReported(by, id, "l1", "Off it goes"), "report_self", 403);
    const [g] = (await svc.listReportGroups(id)).groups;
    assert.equal(g.ownShop, true);
    assert.doesNotMatch(JSON.stringify(g), /u1/, "no trace of the reporter");
  }
  assert.equal(w.state.reports[0].status, "OPEN");
  assert.deepEqual(w.state.unpublished, []);
  const [other] = (await svc.listReportGroups("a1")).groups;
  assert.deepEqual([other.ownShop, other.reports[0].reporter.email], [false, "u1@example.test"]);
});

test("nobody can report their own shop's listing", async () => {
  const w = world();
  const { submitReport } = load(w);
  for (const id of ["owner1", "staff1"]) await rejects(submitReport({ id, email: id + "@example.test" }, "soy", { reason: "UNSAFE" }, ctx), "report_own_shop", 409);
  assert.equal(w.state.reports.length, 0);
  assert.equal(w.state.limiterHits.size, 0, "it doesn't use up the daily limit");
});

// ---- the seller never learns who reported -------------------------------------------------

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
}

test("no seller-facing or public file reads a report or its reporter", () => {
  const rel = (p) => path.relative(root, p).split(path.sep).join("/");
  const sellerSide = [
    ...walk(path.join(root, "src/pages/api/market")).filter((f) => !f.endsWith("/market/listings/[id]/report.ts")),
    ...walk(path.join(root, "src/pages/account/seller")),
    ...walk(path.join(root, "src/pages/market")),
    path.join(root, "src/lib/market/storefront.ts"),
    path.join(root, "src/lib/market/storefront-core.ts"),
    path.join(root, "src/lib/market/storefront-select.ts"),
    path.join(root, "src/lib/market/seller-listings.ts"),
    path.join(root, "src/lib/market/seller-page.ts"),
    path.join(root, "src/lib/market/seller-api.ts"),
    path.join(root, "src/lib/market/seller-access.ts"),
    path.join(root, "src/lib/market/credentials.ts"),
    path.join(root, "src/lib/emails/market-listing-decision.ts"),
    path.join(root, "src/components/market/seller-ui.tsx"),
    path.join(root, "src/components/market/ListingForm.tsx"),
  ];
  const offenders = sellerSide.filter((f) => /reporterUserId|marketListingReport|MarketListingReport|\breporter\b/.test(fs.readFileSync(f, "utf8"))).map(rel);
  assert.deepEqual(offenders, []);
  // The one public route that files a report never selects a reporter either: it only writes.
  const route = fs.readFileSync(path.join(root, "src/pages/api/market/listings/[id]/report.ts"), "utf8");
  assert.doesNotMatch(route, /reporterUserId|findMany|select/);
});

test("the reporter is read in one place: the admin queue", () => {
  const readers = walk(path.join(root, "src")).filter((f) => /\.(ts|tsx)$/.test(f) && /reporter\s*:\s*\{\s*select/.test(fs.readFileSync(f, "utf8"))).map((f) => path.relative(root, f).split(path.sep).join("/"));
  assert.deepEqual(readers, ["src/lib/market/reports.ts"]);
  const adminApi = fs.readFileSync(path.join(root, "src/pages/api/admin/market/reports/index.ts"), "utf8");
  assert.match(adminApi, /requireMarketAdmin/);
});

test("the report acknowledgement and the takedown notice never name a reporter", async () => {
  const mail = await loadTs("src/lib/emails/market-listing-decision.ts");
  const copy = mail.listingDecisionCopy("unpublished", "Soy candle", "Sold as safe, isn't");
  assert.doesNotMatch(JSON.stringify(copy), /report(ed|er)/i);
  assert.doesNotMatch(R.REPORT_ACK, /@/);
});
