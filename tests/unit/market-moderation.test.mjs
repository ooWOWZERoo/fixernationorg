// SP-M2c: listing review, takedowns, the go-live gate and the category tree.
import test from "node:test";
import assert from "node:assert/strict";
import { loadServer, loadTs } from "./_market-load.mjs";

const rules = await loadTs("src/lib/market/listing-rules.ts");
const { goLiveProblems } = await loadTs("src/lib/market/listing-gate.ts");
const mod = await loadTs("src/lib/market/moderation-rules.ts");
const cat = await loadTs("src/lib/market/category-rules.ts");
const input = await loadTs("src/lib/market/moderation-input.ts");
const { listingSearchWhere } = await loadTs("src/lib/market/listing-search-core.ts");
const { describeAudit } = await loadTs("src/lib/market/audit-text.ts");
const { listingDecisionCopy } = await loadTs("src/lib/emails/market-listing-decision.ts");

const STATUSES = ["DRAFT", "PENDING_REVIEW", "APPROVED", "REJECTED", "UNPUBLISHED"];
const ACTIONS = ["submit", "approve", "reject", "unpublish", "republish"];
const seller = (unpublishedBy = null) => ({ by: "SELLER", unpublishedBy });
const admin = (unpublishedBy = null) => ({ by: "ADMIN", unpublishedBy });

test("who may do what: sellers submit, admins decide, both can take a listing down", () => {
  const moves = (who) => STATUSES.flatMap((s) => ACTIONS.flatMap((a) => (rules.nextListingStatus(s, a, who) ? [s + " " + a] : [])));
  assert.deepEqual(moves(seller()), ["DRAFT submit", "APPROVED unpublish", "UNPUBLISHED republish"]);
  assert.deepEqual(moves(admin()), ["PENDING_REVIEW approve", "PENDING_REVIEW reject", "APPROVED unpublish", "UNPUBLISHED republish"]);
});

test("a seller can't bring back a listing an admin took down, but an admin can", () => {
  assert.equal(rules.nextListingStatus("UNPUBLISHED", "republish", seller("ADMIN")), null);
  assert.equal(rules.nextListingStatus("UNPUBLISHED", "republish", seller("SELLER")), "APPROVED");
  // Rows from before the column existed count as the seller's own.
  assert.equal(rules.nextListingStatus("UNPUBLISHED", "republish", seller(null)), "APPROVED");
  assert.equal(rules.nextListingStatus("UNPUBLISHED", "republish", admin("ADMIN")), "APPROVED");
});

test("a takedown can't be undone by editing either", () => {
  for (const material of [[], ["title"], ["price"], ["description", "media", "type", "category"]]) {
    assert.equal(rules.statusAfterEdit("UNPUBLISHED", material, "ADMIN"), null, material.join());
  }
  // The seller's own unpublish behaves as before.
  assert.equal(rules.statusAfterEdit("UNPUBLISHED", [], "SELLER"), "UNPUBLISHED");
  assert.equal(rules.statusAfterEdit("UNPUBLISHED", ["title"], "SELLER"), "DRAFT");
  // The admin flag only matters while unpublished.
  assert.equal(rules.statusAfterEdit("DRAFT", ["title"], "ADMIN"), "DRAFT");
});

test("the unpublish record keeps the reason for admins only", () => {
  const now = new Date("2026-12-28T00:00:00Z");
  assert.deepEqual(rules.unpublishRecord("ADMIN", "Recalled", now), { unpublishedBy: "ADMIN", unpublishedAt: now, unpublishReason: "Recalled" });
  assert.deepEqual(rules.unpublishRecord("SELLER", "ignored", now), { unpublishedBy: "SELLER", unpublishedAt: now, unpublishReason: null });
  assert.deepEqual(rules.CLEARED_UNPUBLISH, { unpublishedBy: null, unpublishedAt: null, unpublishReason: null });
});

const ready = { sellerStatus: "ACTIVE", agreement: "signed", connect: "ready", accountUnusable: false, categoryActive: true, type: "GOODS_PHYSICAL", depositBps: null, territoryCount: 0, imageCount: 1, hasShippingProfile: true };

test("go-live gate: a physical item needs a picture and a shipping profile", () => {
  assert.deepEqual(goLiveProblems(ready), []);
  assert.deepEqual(goLiveProblems({ ...ready, imageCount: 0 }), ["Add at least one picture of the item."]);
  assert.deepEqual(goLiveProblems({ ...ready, hasShippingProfile: false }), ["Choose a shipping profile so buyers know what shipping costs."]);
  assert.equal(goLiveProblems({ ...ready, imageCount: 0, hasShippingProfile: false }).length, 2);
  // Digital goods and services need neither.
  assert.deepEqual(goLiveProblems({ ...ready, type: "GOODS_DIGITAL", imageCount: 0, hasShippingProfile: false }), []);
  assert.deepEqual(goLiveProblems({ ...ready, type: "SERVICE", priceCents: 10_000, depositBps: 2500, territoryCount: 1, imageCount: 0, hasShippingProfile: false }), []);
});

test("rejection reasons: required, trimmed, 1000 characters at most", () => {
  assert.equal(mod.REASON_MAX, 1000);
  assert.match(mod.reasonProblem("", "a reason"), /Write a reason/);
  assert.match(mod.reasonProblem("   \n ", "a reason"), /Write a reason/);
  assert.equal(mod.reasonProblem("x".repeat(1000), "a reason"), null);
  assert.match(mod.reasonProblem("x".repeat(1001), "a reason"), /1000 characters/);
  assert.equal(mod.reasonProblem("  " + "x".repeat(1000) + "  ", "a reason"), null);
});

test("the checklist and the note become one reason for the seller", () => {
  assert.equal(mod.composeRejectionReason([], ""), "");
  assert.equal(mod.composeRejectionReason([], "  Needs a clearer photo.  "), "Needs a clearer photo.");
  const both = mod.composeRejectionReason(["pictures", "category", "nope"], "Thanks for trying.");
  assert.equal(both, "- The listing doesn't fit the category you picked.\n- The pictures are missing, unclear, or don't show what you're selling.\n\nThanks for trying.");
  assert.equal(mod.composeRejectionReason(["price"], ""), "- The price or the options need a second look.");
  assert.equal(new Set(mod.REVIEW_CHECKLIST.map((c) => c.id)).size, mod.REVIEW_CHECKLIST.length);
});

test("the keyword check only points, whole words, any case", () => {
  assert.deepEqual(mod.keywordHits("A Replica watch, sold as knock-off"), ["replica", "knock-off"]);
  assert.deepEqual(mod.keywordHits("Beautiful hand-made candle"), []);
  assert.deepEqual(mod.keywordHits("replicate the recipe"), []);
  assert.deepEqual(mod.keywordHits("replica replica"), ["replica"]);
  assert.deepEqual(mod.keywordHits("anything", []), []);
  assert.deepEqual(mod.keywordHits("a widget", ["widget"]), ["widget"]);
});

test("requests: decisions and category input", () => {
  const d = (v) => input.decisionSchema.safeParse(v);
  assert.equal(d({ action: "approve" }).success, true);
  assert.equal(d({ action: "reinstate" }).success, true);
  assert.equal(d({ action: "reject" }).success, false);
  assert.equal(d({ action: "reject", reason: "   " }).success, false);
  assert.equal(d({ action: "reject", reason: "x".repeat(1001) }).success, false);
  assert.equal(d({ action: "reject", reason: "x".repeat(1000) }).success, true);
  assert.equal(d({ action: "unpublish", reason: "Recalled" }).success, true);
  assert.equal(d({ action: "approve", reason: "extra" }).success, false);
  assert.equal(d({ action: "delete" }).success, false);
  assert.equal(input.queueQuerySchema.parse({}).status, "PENDING_REVIEW");
  assert.equal(input.queueQuerySchema.safeParse({ status: "DRAFT" }).success, false);
  assert.equal(input.createCategorySchema.safeParse({ name: "Candles" }).success, true);
  assert.equal(input.createCategorySchema.safeParse({ name: "Candles", sortOrder: 4 }).success, false);
  assert.equal(input.createCategorySchema.safeParse({ name: "x".repeat(61) }).success, false);
  assert.equal(input.updateCategorySchema.safeParse({}).success, false);
  assert.equal(input.updateCategorySchema.safeParse({ active: false }).success, true);
  assert.equal(input.reorderSchema.safeParse({ parentId: null, ids: [] }).success, false);
});

test("categories: two levels at most, no loops, safe deletes, sibling order", () => {
  assert.equal(cat.parentProblem({ parent: null, childCount: 3 }), null);
  assert.equal(cat.parentProblem({ parent: { id: "p", parentId: null }, childCount: 0 }), null);
  assert.match(cat.parentProblem({ id: "a", parent: { id: "a", parentId: null }, childCount: 0 }), /under itself/);
  assert.match(cat.parentProblem({ id: "a", parent: { id: "p", parentId: "root" }, childCount: 0 }), /two levels/);
  assert.match(cat.parentProblem({ id: "a", parent: { id: "p", parentId: null }, childCount: 2 }), /own subcategories/);
  assert.equal(cat.deleteProblem({ listingCount: 0, childCount: 0, termsCount: 0 }), null);
  assert.match(cat.deleteProblem({ listingCount: 1, childCount: 0, termsCount: 0 }), /has listings/);
  assert.match(cat.deleteProblem({ listingCount: 0, childCount: 1, termsCount: 0 }), /subcategories/);
  assert.match(cat.deleteProblem({ listingCount: 0, childCount: 0, termsCount: 1 }), /terms/);
  assert.equal(cat.reorderProblem(["a", "b"], ["b", "a"]), null);
  assert.match(cat.reorderProblem(["a", "b"], ["a", "a"]), /twice/);
  assert.match(cat.reorderProblem(["a", "b"], ["a"]), /changed/);
  assert.match(cat.reorderProblem(["a", "b"], ["a", "c"]), /changed/);
  assert.equal(cat.taxCodeProblem("txcd_10000000"), null);
  assert.notEqual(cat.taxCodeProblem("10000000"), null);
  assert.notEqual(cat.taxCodeProblem("txcd_1"), null);
  assert.notEqual(cat.categoryNameProblem("  "), null);
  assert.equal(cat.categoryNameProblem("Candles"), null);
});

// A tiny evaluator for the parts of a Prisma "where" the search uses, so the test runs
// the real query against rows instead of only reading its shape.
function matchesWhere(row, where) {
  return Object.entries(where).every(([key, want]) => {
    if (key === "AND") return want.every((w) => matchesWhere(row, w));
    if (key === "OR") return want.some((w) => matchesWhere(row, w));
    const have = row[key];
    if (want !== null && typeof want === "object" && "contains" in want) return String(have ?? "").toLowerCase().includes(want.contains.toLowerCase());
    if (want !== null && typeof want === "object") return have !== null && have !== undefined && matchesWhere(have, want);
    return have === want;
  });
}
const listing = (id, over = {}) => ({
  id, status: "APPROVED", title: "Candle " + id, description: "Wax",
  category: { active: true, parentId: null, parent: null }, ...over,
  seller: { status: "ACTIVE", isTest: false, ...(over.seller ?? {}) },
});

test("search hides suspended sellers' listings and closed categories without touching the rows", () => {
  const rows = [
    listing("live"),
    listing("suspended", { seller: { status: "SUSPENDED" } }),
    listing("closed-seller", { seller: { status: "CLOSED" } }),
    listing("draft-seller", { seller: { status: "DRAFT" } }),
    listing("cat-off", { category: { active: false, parentId: null, parent: null } }),
    listing("child-ok", { category: { active: true, parentId: "p", parent: { active: true } } }),
    listing("child-parent-off", { category: { active: true, parentId: "p", parent: { active: false } } }),
    listing("pending", { status: "PENDING_REVIEW" }),
    listing("taken-down", { status: "UNPUBLISHED" }),
  ];
  const before = JSON.stringify(rows);
  const found = (search) => rows.filter((r) => matchesWhere(r, listingSearchWhere(search))).map((r) => r.id);
  assert.deepEqual(found({}), ["live", "child-ok"]);
  assert.deepEqual(found({ q: "candle" }), ["live", "child-ok"]);
  assert.equal(JSON.stringify(rows), before);
  // Reinstating the seller brings the listing back with no other change.
  rows[1].seller.status = "ACTIVE";
  assert.deepEqual(found({}), ["live", "suspended", "child-ok"]);
});

test("the seller timeline words the new events", () => {
  assert.equal(describeAudit("market.listing.approved", {}).title, "Listing approved");
  assert.equal(describeAudit("market.listing.rejected", { reason: "Blurry" }).detail, "Reason: Blurry");
  assert.equal(describeAudit("market.listing.unpublished", { by: "ADMIN", reason: "Recalled" }).title, "Listing taken off the shop by an admin");
  assert.equal(describeAudit("market.listing.unpublished", {}).title, "Listing unpublished by the seller");
  assert.equal(describeAudit("market.listing.reinstated", { takenDownBy: "ADMIN" }).detail, "It had been taken down by an admin");
  assert.equal(describeAudit("market.category.updated", { label: "Candles", fields: ["active"], activeTo: false }).detail, "Candles. Turned off");
});

test("seller messages say what happened, and the reason shows only where it helps", () => {
  const c = (kind, reason) => listingDecisionCopy(kind, "Soy candle", reason);
  assert.match(c("approved", null).paragraphs[0], /on the shop now/);
  assert.deepEqual(c("rejected", "- Blurry picture\n\nTry again").paragraphs.slice(1, 3), ["- Blurry picture", "Try again"]);
  assert.ok(c("unpublished", "Recalled").paragraphs.includes("Recalled"));
  assert.ok(!c("unpublished", null).paragraphs.includes("Why:"));
  for (const kind of ["approved", "rejected", "unpublished", "reinstated"]) {
    const copy = c(kind, "Reason");
    assert.ok(!JSON.stringify(copy).includes("\u2014"), kind + " has no em dash");
  }
});

// ---- The real library code against a small fake database ----

const clone = (v) => structuredClone(v);
function matches(row, where = {}) {
  return Object.entries(where).every(([k, v]) => {
    if (k === "OR") return v.some((w) => matches(row, w));
    if (v && typeof v === "object" && !(v instanceof Date)) return v.in ? v.in.includes(row[k]) : v.not !== undefined ? row[k] !== v.not : true;
    return row[k] === v;
  });
}

function world(over = {}) {
  const state = {
    sellers: [{ id: "s1", status: "ACTIVE", displayName: "Wax Works", slug: "wax", ownerUserId: "owner1", isTest: false, stripeAccountId: "acct_1", stripeDetailsSubmitted: true, stripeTransfersActive: true, stripeRequirementsDue: null, stripeSyncedAt: null, stripeSimulated: false, agreementAcceptedVersion: 1 }],
    users: [{ id: "owner1", email: "owner@example.test" }],
    categories: [
      { id: "c1", slug: "candles", name: "Candles", parentId: null, sortOrder: 0, active: true, taxCode: null },
      { id: "c2", slug: "soaps", name: "Soaps", parentId: null, sortOrder: 1, active: true, taxCode: null },
      { id: "c3", slug: "scented", name: "Scented", parentId: "c1", sortOrder: 0, active: true, taxCode: null },
    ],
    listings: [{
      id: "l1", sellerId: "s1", type: "GOODS_PHYSICAL", status: "PENDING_REVIEW", title: "Soy candle", slug: "soy", description: "Wax", categoryId: "c1", priceCents: 1800,
      shippingProfileId: "sp1", handlingDays: 2, reviewedBy: null, reviewedAt: null, rejectionReason: null, publishedAt: null, unpublishedBy: null, unpublishedAt: null, unpublishReason: null,
      variants: [{ id: "v1", label: "Default", priceCents: null, stockQty: 5, reservedQty: 0, active: true }],
      media: [{ id: "m1", kind: "IMAGE", url: "https://res.cloudinary.com/demo/a.jpg", sortOrder: 0 }],
      serviceDetail: null, territories: [], category: { id: "c1", name: "Candles" }, shippingProfile: { id: "sp1", name: "Flat" },
    }],
    terms: [],
    auditLog: [], notifications: [], emails: [], locks: [], credentials: [],
    ...over,
  };
  const tables = { marketListing: "listings", seller: "sellers", user: "users", marketCategory: "categories", commercialTerms: "terms", marketSellerCredential: "credentials" };
  const hydrate = (name, row) => {
    if (!row) return null;
    const out = clone(row);
    if (name === "marketListing") out.seller = clone(state.sellers.find((s) => s.id === row.sellerId));
    if (name === "marketCategory") {
      out.parent = row.parentId ? clone(state.categories.find((c) => c.id === row.parentId)) : null;
      out._count = { listings: state.listings.filter((l) => l.categoryId === row.id).length, children: state.categories.filter((c) => c.parentId === row.id).length };
    }
    return out;
  };
  const table = (name) => {
    const rows = () => state[tables[name]];
    return {
      findUnique: async ({ where, select }) => {
        const row = hydrate(name, rows().find((r) => matches(r, where)));
        const team = select?.members?.where?.userId;
        return row && team ? { ...row, members: (row.members ?? []).filter((id) => id === team).map((id) => ({ id })) } : row;
      },
      findFirst: async ({ where }) => hydrate(name, rows().find((r) => matches(r, where))),
      findMany: async ({ where } = {}) => rows().filter((r) => matches(r, where)).map((r) => hydrate(name, r)),
      count: async ({ where } = {}) => rows().filter((r) => matches(r, where)).length,
      aggregate: async ({ where }) => ({ _max: { sortOrder: rows().filter((r) => matches(r, where)).reduce((m, r) => Math.max(m ?? -1, r.sortOrder), null) } }),
      create: async ({ data }) => {
        if (name === "marketCategory" && rows().some((r) => r.slug === data.slug)) {
          const { Prisma } = await import("@prisma/client");
          throw new Prisma.PrismaClientKnownRequestError("dup", { code: "P2002", clientVersion: "x", meta: { target: ["slug"] } });
        }
        const row = { id: name + "-" + (rows().length + 1), ...data };
        rows().push(row);
        return clone(row);
      },
      update: async ({ where, data }) => Object.assign(rows().find((r) => matches(r, where)), data),
      updateMany: async ({ where, data }) => {
        const hit = rows().filter((r) => matches(r, where));
        hit.forEach((r) => Object.assign(r, data));
        return { count: hit.length };
      },
      delete: async ({ where }) => { state[tables[name]] = rows().filter((r) => !matches(r, where)); },
    };
  };
  const audit = { create: async ({ data }) => { state.auditLog.push(clone(data)); } };
  const make = () => new Proxy({}, {
    get: (_t, name) => {
      if (name === "auditLog") return audit;
      if (name === "$queryRaw") return async (strings, ...values) => { state.locks.push(String(values[0])); return []; };
      return table(name);
    },
  });
  const db = new Proxy({}, {
    get: (_t, name) => name !== "$transaction" ? make()[name] : async (fn) => {
      const snapshot = clone({ sellers: state.sellers, listings: state.listings, categories: state.categories, auditLog: state.auditLog });
      try { return await fn(make()); } catch (err) { Object.assign(state, snapshot); throw err; }
    },
  });
  const stubs = {
    "@/lib/db": { db },
    "@/lib/email": { sendTransactionalEmail: async (m) => { state.emails.push(m); } },
    "@/lib/notifications": { createNotification: async (...a) => { state.notifications.push(a); } },
    "@/lib/market/connect": { isSimulatedGateway: async () => false },
    "@/lib/market/documents": { latestSellerAgreement: async () => ({ version: 1 }) },
  };
  return { state, stubs };
}

const by = { actor: { id: "a1", email: "admin@example.test" }, ip: null };
const rejects = async (promise, code) => {
  await assert.rejects(promise, (err) => { assert.equal(err.code, code); return true; });
};

test("approving: locks the listing, passes the gate, writes the audit row and tells the seller", async () => {
  const w = world();
  const { approveListing } = loadServer("src/lib/market/moderation.ts", w.stubs);
  const r = await approveListing(by, "a1", "l1");
  assert.equal(r.ok, true);
  const row = w.state.listings[0];
  assert.equal(row.status, "APPROVED");
  assert.equal(row.reviewedBy, "a1");
  assert.ok(row.publishedAt instanceof Date);
  assert.deepEqual(w.state.locks, ["market-listing:l1"]);
  assert.equal(w.state.auditLog.length, 1);
  assert.equal(w.state.auditLog[0].action, "market.listing.approved");
  assert.equal(w.state.auditLog[0].actorId, "a1");
  assert.equal(w.state.auditLog[0].resourceId, "l1");
  assert.equal(w.state.notifications.length, 1);
  assert.equal(w.state.notifications[0][0], "owner1");
  assert.equal(w.state.notifications[0][1], "MARKET_LISTING_APPROVED");
  assert.equal(w.state.emails.length, 1);
  assert.equal(w.state.emails[0].to, "owner@example.test");
});

test("approving is refused for a seller who isn't active, and nothing changes", async () => {
  for (const status of ["SUSPENDED", "CLOSED", "DRAFT"]) {
    const w = world();
    w.state.sellers[0].status = status;
    const m = loadServer("src/lib/market/moderation.ts", w.stubs);
    await rejects(m.approveListing(by, "a1", "l1"), "seller_not_active");
    await rejects(m.rejectListing(by, "a1", "l1", "Not good"), "seller_not_active");
    assert.equal(w.state.listings[0].status, "PENDING_REVIEW", status);
    assert.equal(w.state.auditLog.length, 0);
    assert.equal(w.state.notifications.length, 0);
  }
});

test("approving runs the same gate as submitting: the problems come back and the listing stays put", async () => {
  const cases = [
    [(w) => { w.state.listings[0].media = []; }, /picture/],
    [(w) => { w.state.listings[0].media = [{ id: "m1", kind: "VIDEO", url: "https://res.cloudinary.com/demo/a.mp4" }]; }, /picture/],
    [(w) => { w.state.listings[0].shippingProfileId = null; }, /shipping profile/],
    [(w) => { w.state.categories[0].active = false; }, /category/],
    [(w) => { w.state.sellers[0].agreementAcceptedVersion = null; }, /agreement/],
    [(w) => { w.state.sellers[0].stripeTransfersActive = false; }, /Stripe/],
  ];
  for (const [change, expected] of cases) {
    const w = world();
    change(w);
    const { approveListing } = loadServer("src/lib/market/moderation.ts", w.stubs);
    const r = await approveListing(by, "a1", "l1");
    assert.equal(r.ok, false);
    assert.ok(r.problems.some((p) => expected.test(p)), r.problems.join("|"));
    assert.equal(w.state.listings[0].status, "PENDING_REVIEW");
    assert.equal(w.state.auditLog.length, 0);
    assert.equal(w.state.notifications.length, 0);
  }
  // A digital item needs neither pictures nor shipping.
  const w = world();
  Object.assign(w.state.listings[0], { type: "GOODS_DIGITAL", media: [], shippingProfileId: null });
  const { approveListing } = loadServer("src/lib/market/moderation.ts", w.stubs);
  assert.equal((await approveListing(by, "a1", "l1")).ok, true);
});

test("a parent category that's switched off blocks approval too", async () => {
  const w = world();
  w.state.listings[0].categoryId = "c3";
  w.state.categories[0].active = false;
  const { approveListing } = loadServer("src/lib/market/moderation.ts", w.stubs);
  const r = await approveListing(by, "a1", "l1");
  assert.equal(r.ok, false);
});

test("nobody decides about a listing from a shop they own or work for, and each try is kept", async () => {
  const start = { approve: "PENDING_REVIEW", reject: "PENDING_REVIEW", unpublish: "APPROVED", reinstate: "UNPUBLISHED" };
  for (const side of ["owner", "staff"]) for (const [action, status] of Object.entries(start)) {
    const w = world();
    w.state.listings[0].status = status;
    if (side === "owner") w.state.sellers[0].ownerUserId = "a1"; else w.state.sellers[0].members = ["a1"];
    const m = loadServer("src/lib/market/moderation.ts", w.stubs);
    const run = (who) => ({ approve: () => m.approveListing(who, who.actor.id, "l1"), reject: () => m.rejectListing(who, who.actor.id, "l1", "Call 717-555-0142"), unpublish: () => m.forceUnpublish(who, "l1", "Call 717-555-0142"), reinstate: () => m.reinstateListing(who, "l1") })[action]();
    await assert.rejects(run(by), (err) => { assert.deepEqual([err.code, err.status], ["own_shop", 403], side + " " + action); return true; });
    assert.equal(w.state.listings[0].status, status);
    assert.equal(w.state.emails.length + w.state.notifications.length, 0);
    assert.deepEqual(w.state.auditLog.map((a) => [a.action, a.actorId, a.resource, a.resourceId, a.metadata]), [["market.own_party.refused", "a1", "Seller", "s1", { what: "listing_" + action }]]);
    assert.equal((await run({ actor: { id: "a2", email: "other@example.test" }, ip: null })).ok, true, "another admin can");
  }
});

test("a reason that mentions an email, a phone or an address keeps the rest of its words in the audit log", async () => {
  for (const [action, status] of [["rejectListing", "PENDING_REVIEW"], ["forceUnpublish", "APPROVED"]]) {
    const w = world();
    w.state.listings[0].status = status;
    const m = loadServer("src/lib/market/moderation.ts", w.stubs);
    const reason = "Recalled, write to maker@example.com or 12 Main Street";
    await (action === "rejectListing" ? m.rejectListing(by, "a1", "l1", reason) : m.forceUnpublish(by, "l1", reason));
    assert.equal(w.state.auditLog[0].metadata.reason, "Recalled, write to [redacted] or [redacted]");
  }
});

test("only a listing waiting for review can be approved or sent back", async () => {
  for (const status of ["DRAFT", "APPROVED", "REJECTED", "UNPUBLISHED"]) {
    const w = world();
    w.state.listings[0].status = status;
    const m = loadServer("src/lib/market/moderation.ts", w.stubs);
    await rejects(m.approveListing(by, "a1", "l1"), "listing_not_pending");
    await rejects(m.rejectListing(by, "a1", "l1", "No"), "listing_not_pending");
    assert.equal(w.state.listings[0].status, status);
  }
  const w = world();
  const m = loadServer("src/lib/market/moderation.ts", w.stubs);
  await rejects(m.approveListing(by, "a1", "missing"), "listing_not_found");
});

test("sending back needs a reason, keeps it, and tells the seller", async () => {
  const w = world();
  const m = loadServer("src/lib/market/moderation.ts", w.stubs);
  for (const bad of ["", "   ", "x".repeat(1001)]) await rejects(m.rejectListing(by, "a1", "l1", bad), "reason_invalid");
  assert.equal(w.state.listings[0].status, "PENDING_REVIEW");
  const reason = "- The pictures are missing.\n\nPlease add two.";
  assert.equal((await m.rejectListing(by, "a1", "l1", "  " + reason + "  ")).ok, true);
  const row = w.state.listings[0];
  assert.equal(row.status, "REJECTED");
  assert.equal(row.rejectionReason, reason);
  assert.equal(w.state.auditLog.map((a) => a.action).join(), "market.listing.rejected");
  assert.equal(w.state.notifications[0][1], "MARKET_LISTING_REJECTED");
  assert.ok(w.state.emails[0].text.includes("Please add two."));
});

test("a failed audit write undoes the decision", async () => {
  const w = world();
  const real = w.stubs["@/lib/db"].db;
  const failing = new Proxy({}, { get: (_t, name) => name !== "$transaction" ? real[name] : (fn) => real.$transaction((tx) => fn(new Proxy({}, { get: (_x, n) => (n === "auditLog" ? { create: async () => { throw new Error("audit down"); } } : tx[n]) }))) });
  const { approveListing } = loadServer("src/lib/market/moderation.ts", { ...w.stubs, "@/lib/db": { db: failing } });
  await assert.rejects(approveListing(by, "a1", "l1"), /audit down/);
  assert.equal(w.state.listings[0].status, "PENDING_REVIEW");
  assert.equal(w.state.notifications.length, 0);
});

test("a force-unpublish takes a live listing down, records who, and the seller can't undo it", async () => {
  const w = world();
  w.state.listings[0].status = "APPROVED";
  const m = loadServer("src/lib/market/moderation.ts", w.stubs);
  await rejects(m.forceUnpublish(by, "l1", "  "), "reason_invalid");
  assert.equal((await m.forceUnpublish(by, "l1", "Recalled by the maker")).ok, true);
  const row = w.state.listings[0];
  assert.equal(row.status, "UNPUBLISHED");
  assert.equal(row.unpublishedBy, "ADMIN");
  assert.equal(row.unpublishReason, "Recalled by the maker");
  assert.ok(row.unpublishedAt instanceof Date);
  assert.deepEqual(w.state.auditLog.map((a) => [a.action, a.metadata.by, a.metadata.reason]), [["market.listing.unpublished", "ADMIN", "Recalled by the maker"]]);
  assert.equal(w.state.notifications[0][1], "MARKET_LISTING_UNPUBLISHED");

  // The seller's side: edit, territory change and unpublish are all refused or no-ops, and the row doesn't move.
  const seller = loadServer("src/lib/market/seller-listings.ts", w.stubs);
  const ctx = { seller: w.state.sellers[0], userId: "owner1", email: "owner@example.test" };
  const who = { ctx, ip: null };
  const content = { type: "GOODS_PHYSICAL", title: "New title", description: "Wax", categoryId: "c1", priceCents: 1800, handlingDays: 2, shippingProfileId: null, taxCode: null, variants: [], media: [{ kind: "IMAGE", url: "https://res.cloudinary.com/demo/a.jpg" }], service: null };
  const before = JSON.stringify(w.state.listings[0]);
  await rejects(seller.saveListing(who, "l1", content), "listing_taken_down");
  await rejects(seller.saveListing(who, "l1", { ...content, title: "Soy candle" }), "listing_taken_down");
  await rejects(seller.submitListing(who, "l1"), "listing_not_submittable");
  await rejects(seller.unpublishListing(who, "l1"), "listing_not_live");
  await rejects(seller.deleteListing(who, "l1"), "listing_not_deletable");
  assert.equal(JSON.stringify(w.state.listings[0]), before);
  assert.equal(w.state.auditLog.length, 1);
});

test("a seller's own unpublish is recorded as theirs, and an admin can still reinstate it", async () => {
  const w = world();
  w.state.listings[0].status = "APPROVED";
  const seller = loadServer("src/lib/market/seller-listings.ts", w.stubs);
  const who = { ctx: { seller: w.state.sellers[0], userId: "owner1", email: "owner@example.test" }, ip: null };
  await seller.unpublishListing(who, "l1");
  assert.equal(w.state.listings[0].unpublishedBy, "SELLER");
  assert.equal(w.state.listings[0].unpublishReason, null);
  const m = loadServer("src/lib/market/moderation.ts", w.stubs);
  assert.equal((await m.reinstateListing(by, "l1")).ok, true);
  assert.equal(w.state.listings[0].status, "APPROVED");
  assert.deepEqual([w.state.listings[0].unpublishedBy, w.state.listings[0].unpublishedAt, w.state.listings[0].unpublishReason], [null, null, null]);
});

test("reinstating: admin only path, seller must be active, the gate runs again, takedown fields clear", async () => {
  const taken = () => {
    const w = world();
    Object.assign(w.state.listings[0], { status: "UNPUBLISHED", unpublishedBy: "ADMIN", unpublishedAt: new Date(), unpublishReason: "Recalled", publishedAt: new Date("2026-12-01") });
    return w;
  };
  let w = taken();
  let m = loadServer("src/lib/market/moderation.ts", w.stubs);
  assert.equal((await m.reinstateListing(by, "l1")).ok, true);
  assert.equal(w.state.listings[0].status, "APPROVED");
  assert.equal(w.state.listings[0].unpublishedBy, null);
  assert.equal(w.state.listings[0].publishedAt.toISOString().slice(0, 10), "2026-12-01");
  assert.deepEqual(w.state.auditLog.map((a) => [a.action, a.metadata.takenDownBy]), [["market.listing.reinstated", "ADMIN"]]);
  assert.equal(w.state.notifications[0][1], "MARKET_LISTING_REINSTATED");

  w = taken();
  w.state.sellers[0].status = "SUSPENDED";
  m = loadServer("src/lib/market/moderation.ts", w.stubs);
  await rejects(m.reinstateListing(by, "l1"), "seller_not_active");

  w = taken();
  w.state.listings[0].media = [];
  m = loadServer("src/lib/market/moderation.ts", w.stubs);
  const r = await m.reinstateListing(by, "l1");
  assert.equal(r.ok, false);
  assert.equal(w.state.listings[0].status, "UNPUBLISHED");

  w = taken();
  w.state.listings[0].status = "APPROVED";
  m = loadServer("src/lib/market/moderation.ts", w.stubs);
  await rejects(m.reinstateListing(by, "l1"), "listing_not_unpublished");
  await rejects(m.forceUnpublish(by, "missing", "x"), "listing_not_found");
});

test("only a live listing can be force-unpublished", async () => {
  for (const status of ["DRAFT", "PENDING_REVIEW", "REJECTED", "UNPUBLISHED"]) {
    const w = world();
    w.state.listings[0].status = status;
    const m = loadServer("src/lib/market/moderation.ts", w.stubs);
    await rejects(m.forceUnpublish(by, "l1", "Why"), "listing_not_live");
  }
});

test("categories: add, move under a parent, depth and slug rules", async () => {
  const w = world();
  const c = loadServer("src/lib/market/categories.ts", w.stubs);
  const made = await c.createCategory(by, { name: "Beeswax" }, false);
  assert.equal(made.slug, "beeswax");
  assert.equal(made.sortOrder, 2);
  assert.equal(w.state.auditLog.at(-1).action, "market.category.created");
  assert.deepEqual(w.state.locks.at(-1), "market-categories");
  const dup = await c.createCategory(by, { name: "Beeswax" }, false);
  assert.equal(dup.slug, "beeswax-2");
  await rejects(c.createCategory(by, { name: "Other", slug: "candles" }, false), "slug_taken");
  await rejects(c.createCategory(by, { name: "Other", slug: "Bad Slug" }, false), "slug_invalid");
  await rejects(c.createCategory(by, { name: "  " }, false), "name_invalid");
  await rejects(c.createCategory(by, { name: "Deep", parentId: "c3" }, false), "parent_invalid");
  await rejects(c.createCategory(by, { name: "Lost", parentId: "nope" }, false), "parent_not_found");
  const child = await c.createCategory(by, { name: "Pillars", parentId: "c1" }, false);
  assert.equal(child.parentId, "c1");
  // c1 has children, so it can't go under c2; c3 is already a child, so nothing can go under it.
  await rejects(c.updateCategory(by, "c1", { parentId: "c2" }, false), "parent_invalid");
  await rejects(c.updateCategory(by, "c2", { parentId: "c3" }, false), "parent_invalid");
  await rejects(c.updateCategory(by, "c2", { parentId: "c2" }, false), "parent_invalid");
  await rejects(c.updateCategory(by, "missing", { name: "x" }, false), "category_not_found");
});

test("categories: only a Super Admin changes a tax code", async () => {
  const w = world();
  const c = loadServer("src/lib/market/categories.ts", w.stubs);
  await rejects(c.createCategory(by, { name: "Taxed", taxCode: "txcd_10000000" }, false), "tax_code_super_admin");
  await rejects(c.updateCategory(by, "c1", { taxCode: "txcd_10000000" }, false), "tax_code_super_admin");
  await rejects(c.updateCategory(by, "c1", { taxCode: null }, false), "tax_code_super_admin");
  await rejects(c.updateCategory(by, "c1", { taxCode: "10000000" }, true), "tax_code_invalid");
  assert.equal(w.state.categories[0].taxCode, null);
  assert.equal(w.state.auditLog.length, 0);
  const saved = await c.updateCategory(by, "c1", { taxCode: "txcd_10000000" }, true);
  assert.equal(saved.taxCode, "txcd_10000000");
  assert.equal(w.state.auditLog[0].metadata.taxCodeChanged, true);
  // A plain admin can still do everything else.
  const renamed = await c.updateCategory(by, "c1", { name: "Candles and wax" }, false);
  assert.equal(renamed.name, "Candles and wax");
  assert.equal(w.state.categories[0].taxCode, "txcd_10000000");
});

test("categories: turning one off changes the category and nothing else", async () => {
  const w = world();
  const listingsBefore = JSON.stringify(w.state.listings);
  const c = loadServer("src/lib/market/categories.ts", w.stubs);
  await c.updateCategory(by, "c1", { active: false }, false);
  assert.equal(w.state.categories[0].active, false);
  assert.equal(JSON.stringify(w.state.listings), listingsBefore);
  const entry = w.state.auditLog[0];
  assert.equal(entry.action, "market.category.updated");
  assert.deepEqual([entry.metadata.activeFrom, entry.metadata.activeTo], [true, false]);
  // Saving the same values writes nothing.
  await c.updateCategory(by, "c1", { active: false }, false);
  assert.equal(w.state.auditLog.length, 1);
});

test("categories: one with listings, subcategories or terms can't be deleted; an empty one can", async () => {
  const w = world();
  const c = loadServer("src/lib/market/categories.ts", w.stubs);
  await rejects(c.deleteCategory(by, "c1"), "category_in_use");
  w.state.listings[0].categoryId = "c2";
  await rejects(c.deleteCategory(by, "c2"), "category_in_use");
  await rejects(c.deleteCategory(by, "c1"), "category_in_use");
  w.state.listings[0].categoryId = "c1";
  w.state.categories = w.state.categories.filter((x) => x.id !== "c3");
  w.state.listings[0].categoryId = "c1";
  w.state.terms.push({ id: "t1", scope: "CATEGORY", scopeRef: "c2" });
  await rejects(c.deleteCategory(by, "c2"), "category_in_use");
  w.state.terms = [];
  await c.deleteCategory(by, "c2");
  assert.deepEqual(w.state.categories.map((x) => x.id), ["c1"]);
  assert.equal(w.state.auditLog.at(-1).action, "market.category.deleted");
  await rejects(c.deleteCategory(by, "c2"), "category_not_found");
  assert.equal(w.state.auditLog.filter((a) => a.action === "market.category.deleted").length, 1);
});

test("categories: reordering needs exactly the current siblings and logs one entry", async () => {
  const w = world();
  w.state.categories.push({ id: "c4", slug: "wax", name: "Wax", parentId: null, sortOrder: 2, active: true, taxCode: null });
  const c = loadServer("src/lib/market/categories.ts", w.stubs);
  await rejects(c.reorderCategories(by, null, ["c1", "c2"]), "order_changed");
  await rejects(c.reorderCategories(by, null, ["c1", "c2", "c2"]), "order_changed");
  await rejects(c.reorderCategories(by, null, ["c1", "c2", "c3"]), "order_changed");
  assert.equal(w.state.auditLog.length, 0);
  await c.reorderCategories(by, null, ["c4", "c1", "c2"]);
  assert.deepEqual(w.state.categories.filter((x) => x.parentId === null).sort((a, b) => a.sortOrder - b.sortOrder).map((x) => x.id), ["c4", "c1", "c2"]);
  assert.deepEqual(w.state.auditLog.map((a) => [a.action, a.metadata.moved]), [["market.category.reordered", 3]]);
  // The same order again moves nothing and writes nothing.
  await c.reorderCategories(by, null, ["c4", "c1", "c2"]);
  assert.equal(w.state.auditLog.length, 1);
});
