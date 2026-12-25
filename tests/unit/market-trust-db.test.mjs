// M5f against a real, throwaway Postgres (see _market-db.mjs): the migration's indexes and checks, a real daily limit, and
// credentials end to end, including expiry judged at read time. Skipped unless MARKET_TEST_PG_URL is set.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { connect, db, disconnect, mails, rnd, shop, skip, stubs, user } from "./_market-db.mjs";
import { loadServer, loadTs } from "./_market-load.mjs";

let reports, creds, rules, listingsLib;
let admin;
const POLICY = ["market.policy.badges.types", "market.policy.badges.expiryRule", "market.policy.reports.priorityThreshold"];

before(async () => {
  await connect();
  if (skip) return;
  const s = { ...stubs, "@/lib/auth": { authOptions: {} }, "next-auth": { getServerSession: async () => null } };
  reports = loadServer("src/lib/market/reports.ts", s);
  creds = loadServer("src/lib/market/credentials.ts", s);
  listingsLib = loadServer("src/lib/market/seller-listings.ts", s);
  rules = await loadTs("src/lib/market/credential-rules.ts");
  admin = await db.user.create({ data: { email: "admin-" + rnd() + "@example.test", name: "Admin", adminRole: "ADMIN" } });
  await db.setting.deleteMany({ where: { key: { in: POLICY } } });
});
after(async () => {
  if (!skip) await db.setting.deleteMany({ where: { key: { in: POLICY } } });
  await disconnect();
});

const setPolicy = (types, rule) =>
  Promise.all([
    types ? db.setting.upsert({ where: { key: POLICY[0] }, create: { key: POLICY[0], value: types }, update: { value: types } }) : db.setting.deleteMany({ where: { key: POLICY[0] } }),
    rule ? db.setting.upsert({ where: { key: POLICY[1] }, create: { key: POLICY[1], value: rule }, update: { value: rule } }) : db.setting.deleteMany({ where: { key: POLICY[1] } }),
  ]);
const day = (d) => new Date(d + "T00:00:00.000Z");
const by = (a) => ({ actor: { id: a.id, email: a.email }, ip: null });
const who = (s) => ({ ctx: { userId: s.owner.id, email: s.owner.email, role: "OWNER", seller: s.seller }, ip: "1.2.3.4" });
const rejects = (promise, code) => assert.rejects(promise, (err) => { assert.equal(err.code, code, err.message); return true; });
const audits = (action, resourceId) => db.auditLog.count({ where: { action, ...(resourceId ? { resourceId } : {}) } });

async function listed(s, over = {}) {
  const cat = over.categoryId ? { id: over.categoryId } : await db.marketCategory.create({ data: { slug: "svc-" + rnd(), name: "Services " + rnd() } });
  const l = await db.marketListing.create({
    data: { sellerId: s.seller.id, type: "SERVICE", status: "APPROVED", title: "Fix " + rnd(), slug: "fix-" + rnd(), description: "x", categoryId: cat.id, priceCents: 5000, serviceDetail: { create: { durationMinutes: 60, depositBps: 2000, leadTimeHours: 24 } }, ...over.data },
  });
  return { listing: l, categoryId: cat.id };
}

test("the migration made the indexes and checks it promised", { skip }, async () => {
  const idx = (await db.$queryRaw`SELECT indexname FROM pg_indexes WHERE tablename IN ('MarketListingReport','MarketSellerCredential')`).map((r) => r.indexname);
  for (const name of ["MarketListingReport_one_open_per_user", "MarketSellerCredential_one_submitted", "MarketListingReport_listingId_status_idx", "MarketSellerCredential_status_expiresAt_idx"]) assert.ok(idx.includes(name), name);
  const col = await db.$queryRaw`SELECT is_nullable, data_type FROM information_schema.columns WHERE table_name = 'MarketCategory' AND column_name = 'requiresCredential'`;
  assert.deepEqual([col[0].is_nullable, col[0].data_type], ["YES", "jsonb"]);
  const fks = await db.$queryRaw`SELECT conname, confdeltype FROM pg_constraint WHERE contype = 'f' AND conrelid IN ('"MarketListingReport"'::regclass, '"MarketSellerCredential"'::regclass)`;
  assert.equal(fks.length, 3);
  assert.ok(fks.every((f) => f.confdeltype === "r"), "every foreign key restricts");
});

test("the database allows one open report per person and listing, and only while it is open", { skip }, async () => {
  const s = await shop();
  const { listing } = await listed(s);
  const [a, b] = [await user(), await user()];
  const mk = (u, status = "OPEN") => db.marketListingReport.create({ data: { listingId: listing.id, reporterUserId: u.id, reason: "UNSAFE", status } });
  await mk(a);
  await assert.rejects(mk(a), (err) => err.code === "P2002");
  await mk(b);
  await mk(a, "DISMISSED");
  await mk(a, "ACTIONED");
  await db.marketListingReport.updateMany({ where: { listingId: listing.id, reporterUserId: a.id, status: "OPEN" }, data: { status: "DISMISSED" } });
  await mk(a);
  assert.equal(await db.marketListingReport.count({ where: { listingId: listing.id, status: "OPEN" } }), 2);
  // A report keeps its listing and its reporter from being deleted.
  await assert.rejects(db.marketListing.delete({ where: { id: listing.id } }), (err) => err.code === "P2003");
  await assert.rejects(db.user.delete({ where: { id: b.id } }), (err) => err.code === "P2003");
});

test("a credential can't be VERIFIED without what was checked, and never holds more than four characters of a number", { skip }, async () => {
  const s = await shop();
  const base = { sellerId: s.seller.id, kind: "INSURANCE", issuer: "Acme Mutual", submittedBy: s.owner.id };
  await assert.rejects(db.marketSellerCredential.create({ data: { ...base, status: "VERIFIED" } }), /verified_needs_check/);
  await assert.rejects(db.marketSellerCredential.create({ data: { ...base, status: "VERIFIED", verifiedAt: new Date(), expiresAt: day("2030-01-01"), checkedSource: "x" } }), /verified_needs_check/);
  await db.marketSellerCredential.create({ data: { ...base, status: "VERIFIED", verifiedBy: admin.id, verifiedAt: new Date(), expiresAt: day("2030-01-01"), checkedSource: "lookup", checkedNote: "ok" } });
  // The later check: who checked it has to be there, and blank text doesn't count.
  const full = { ...base, status: "VERIFIED", verifiedBy: admin.id, verifiedAt: new Date(), expiresAt: day("2030-01-01"), checkedSource: "lookup", checkedNote: "ok" };
  for (const over of [{ verifiedBy: null }, { verifiedBy: " " }, { checkedSource: "" }, { checkedSource: " \n\t" }, { checkedNote: "" }, { checkedNote: "  " }]) {
    await assert.rejects(db.marketSellerCredential.create({ data: { ...full, ...over } }), /verified_who_and_what/, JSON.stringify(over));
  }
  const [con] = await db.$queryRaw`SELECT convalidated FROM pg_constraint WHERE conname = 'MarketSellerCredential_verified_who_and_what'`;
  assert.equal(con.convalidated, true);
  await assert.rejects(db.marketSellerCredential.create({ data: { ...base, referenceLast4: "12345" } }), /reference_last4/);
  // One request waiting per seller, kind and state; a second state is fine.
  const lic = { ...base, kind: "LICENSE", jurisdiction: "TX" };
  await db.marketSellerCredential.create({ data: lic });
  await assert.rejects(db.marketSellerCredential.create({ data: lic }), (err) => err.code === "P2002");
  await db.marketSellerCredential.create({ data: { ...lic, jurisdiction: "CA" } });
  await db.marketSellerCredential.updateMany({ where: { sellerId: s.seller.id, kind: "LICENSE", jurisdiction: "TX" }, data: { status: "REJECTED" } });
  await db.marketSellerCredential.create({ data: lic });
  await assert.rejects(db.seller.delete({ where: { id: s.seller.id } }), (err) => err.code === "P2003");
});

test("reports: a real daily limit of ten, one open per person, and the seller's own view has no trace of it", { skip }, async () => {
  const s = await shop();
  const reporter = await user();
  const { listing } = await listed(s);
  const ctx = { includeTestSellers: true, ip: "1.2.3.4" };
  const me = { id: reporter.id, email: reporter.email };
  const out = await reports.submitReport(me, listing.slug, { reason: "UNSAFE", details: "Loose wiring" }, ctx);
  assert.match(out.message, /Thanks/);
  await rejects(reports.submitReport(me, listing.slug, { reason: "MISLEADING" }, ctx), "report_duplicate");
  assert.equal(await audits("market.report.submitted"), await db.auditLog.count({ where: { action: "market.report.submitted" } }));
  const row = await db.marketListingReport.findFirstOrThrow({ where: { listingId: listing.id } });
  assert.equal(await audits("market.report.submitted", row.id), 1);
  // Two at once: one wins, the other is told it's a duplicate.
  const other = await user();
  const race = await Promise.allSettled([1, 2].map(() => reports.submitReport({ id: other.id, email: other.email }, listing.slug, { reason: "MISLEADING" }, ctx)));
  assert.deepEqual(race.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
  assert.equal(race.find((r) => r.status === "rejected").reason.code, "report_duplicate");
  // Ten different listings reach the limit; the eleventh is refused.
  const heavy = await user();
  for (let i = 0; i < 10; i++) {
    const { listing: l } = await listed(s);
    await reports.submitReport({ id: heavy.id, email: heavy.email }, l.slug, { reason: "MISLEADING" }, ctx);
  }
  const { listing: eleventh } = await listed(s);
  await rejects(reports.submitReport({ id: heavy.id, email: heavy.email }, eleventh.slug, { reason: "MISLEADING" }, ctx), "report_rate_limited");
  assert.equal(await db.marketListingReport.count({ where: { reporterUserId: heavy.id } }), 10);
  // What the seller's own listing screen reads carries nothing about reports or who sent them.
  const mine = await listingsLib.getListing(s.seller.id, listing.id);
  assert.doesNotMatch(JSON.stringify(mine), /report|reporter|UNSAFE|Loose wiring/i);
  assert.doesNotMatch(JSON.stringify(await listingsLib.listSellerListings(s.seller.id)), /report|reporter|Loose wiring/i);
});

test("the admin queue reads the reporter; dismissing and taking down close reports through the real takedown", { skip }, async () => {
  const s = await shop();
  const { listing } = await listed(s);
  const [a, b] = [await user(), await user()];
  const ctx = { includeTestSellers: true, ip: null };
  await reports.submitReport({ id: a.id, email: a.email }, listing.slug, { reason: "IP_CLAIM", details: "My photo" }, ctx);
  await reports.submitReport({ id: b.id, email: b.email }, listing.slug, { reason: "MISLEADING" }, ctx);
  const q = await reports.listReportGroups(admin.id);
  const g = q.groups.find((x) => x.listing.id === listing.id);
  assert.equal(g.openCount, 2);
  assert.equal(g.urgent, true);
  assert.deepEqual(g.reports.map((r) => r.reporter.email).sort(), [a.email, b.email].sort());
  const first = q.groups.findIndex((x) => x.urgent);
  assert.ok(q.groups.slice(0, first + 1).every((x) => x.urgent) || first === 0);
  assert.equal(q.threshold, null, "no threshold is set in this database");
  // Take it down: the listing goes to UNPUBLISHED by ADMIN, the seller is told, the reports close.
  const closed = await reports.takeDownReported(by(admin), admin.id, listing.id, "Uses another maker's photo");
  assert.equal(closed, 2);
  const after = await db.marketListing.findUniqueOrThrow({ where: { id: listing.id } });
  assert.deepEqual([after.status, after.unpublishedBy], ["UNPUBLISHED", "ADMIN"]);
  assert.equal(await db.marketListingReport.count({ where: { listingId: listing.id, status: "ACTIONED" } }), 2);
  assert.equal(await audits("market.report.actioned", listing.id), 1);
  assert.equal(await audits("market.listing.unpublished", listing.id), 1);
  assert.ok(mails.some((m) => m.to === s.owner.email && /off|taken|took/i.test(m.subject)));
  const sellerMail = mails.filter((m) => m.to === s.owner.email).map((m) => m.html + m.text).join(" ");
  assert.ok(!sellerMail.includes(a.email) && !sellerMail.includes(b.email), "the seller's email names no reporter");
  const note = await db.notification.findMany({ where: { userId: s.owner.id } });
  assert.ok(!JSON.stringify(note).includes(a.email));
  // A second listing: dismiss one report, then the rest.
  const { listing: l2 } = await listed(s);
  await reports.submitReport({ id: a.id, email: a.email }, l2.slug, { reason: "MISLEADING" }, ctx);
  await reports.submitReport({ id: b.id, email: b.email }, l2.slug, { reason: "MISLEADING" }, ctx);
  const one = await db.marketListingReport.findFirstOrThrow({ where: { listingId: l2.id, reporterUserId: a.id } });
  assert.equal(await reports.dismissReports(by(admin), admin.id, l2.id, "Fine", one.id), 1);
  assert.equal(await reports.dismissReports(by(admin), admin.id, l2.id, "Fine"), 1);
  assert.equal((await db.marketListing.findUniqueOrThrow({ where: { id: l2.id } })).status, "APPROVED");
  assert.equal(await audits("market.report.dismissed", l2.id), 2);
});

test("credentials stay closed until the owner sets the policy, then run end to end", { skip }, async () => {
  const s = await shop();
  await setPolicy(null, null);
  await rejects(creds.submitCredential(who(s), { kind: "LICENSE", issuer: "State Board", jurisdiction: "TX" }), "credentials_closed");
  assert.deepEqual(await creds.loadSellerBadges(s.seller.id, "America/New_York"), []);
  await setPolicy("LICENSE", "admin_sets_date");
  await rejects(creds.submitCredential(who(s), { kind: "INSURANCE", issuer: "Acme" }), "credential_kind_closed");
  await rejects(creds.submitCredential(who(s), { kind: "LICENSE", issuer: "State Board 123456789", jurisdiction: "TX" }), "credential_invalid");
  const sent = await creds.submitCredential(who(s), { kind: "LICENSE", issuer: "State Board", jurisdiction: "tx", referenceLast4: "4821" });
  assert.deepEqual([sent.status, sent.jurisdiction, sent.referenceLast4], ["SUBMITTED", "TX", "4821"]);
  await rejects(creds.submitCredential(who(s), { kind: "LICENSE", issuer: "State Board", jurisdiction: "TX" }), "credential_pending");
  assert.equal(await audits("market.credential.submitted", sent.id), 1);
  // Not verified yet: no badge.
  assert.deepEqual(await creds.loadSellerBadges(s.seller.id, "America/New_York"), []);
  // An admin who works for the shop can't check it.
  const insider = await db.user.create({ data: { email: "in-" + rnd() + "@example.test", name: "In", adminRole: "ADMIN" } });
  await db.sellerMember.create({ data: { sellerId: s.seller.id, userId: insider.id, role: "STAFF" } });
  const decision = { action: "verify", checkedSource: "State board lookup", checkedNote: "Active, no actions", expiresOn: "2099-06-30" };
  await rejects(creds.decideCredential(by(insider), insider.id, sent.id, decision), "credential_self");
  // The past is refused; a real check works and the seller is told.
  await rejects(creds.decideCredential(by(admin), admin.id, sent.id, { ...decision, expiresOn: "2020-01-01" }), "credential_invalid");
  const verified = await creds.decideCredential(by(admin), admin.id, sent.id, decision);
  assert.equal(verified.status, "VERIFIED");
  assert.equal(await audits("market.credential.verified", sent.id), 1);
  const row = await db.marketSellerCredential.findUniqueOrThrow({ where: { id: sent.id } });
  assert.deepEqual([row.verifiedBy, row.checkedSource, row.checkedNote, row.expiresAt.toISOString().slice(0, 10)], [admin.id, "State board lookup", "Active, no actions", "2099-06-30"]);
  assert.ok(mails.some((m) => m.to === s.owner.email && /checked/i.test(m.subject)));
  await rejects(creds.decideCredential(by(admin), admin.id, sent.id, decision), "credential_not_submitted");
  // Now there's a badge, in the owner's words, and it follows the policy.
  const [badge] = await creds.loadSellerBadges(s.seller.id, "America/New_York");
  assert.match(badge.text, /^License checked \d{1,2} [A-Z][a-z]{2} \d{4}, TX$/);
  await setPolicy("INSURANCE", "admin_sets_date");
  assert.deepEqual(await creds.loadSellerBadges(s.seller.id, "America/New_York"), [], "a kind the owner doesn't allow never shows");
  await setPolicy("LICENSE,INSURANCE", "admin_sets_date");
  // Revoking takes the badge off at once.
  await creds.decideCredential(by(admin), admin.id, sent.id, { action: "revoke", note: "Suspended by the board" });
  assert.deepEqual(await creds.loadSellerBadges(s.seller.id, "America/New_York"), []);
  assert.equal(await audits("market.credential.revoked", sent.id), 1);
  await rejects(creds.decideCredential(by(admin), admin.id, sent.id, { action: "revoke", note: "again" }), "credential_not_verified");
});

test("expiry: judged at read time even if the job never ran, and the job warns at 30 and 7 days once each", { skip }, async () => {
  await setPolicy("LICENSE,INSURANCE", "admin_sets_date");
  const s = await shop();
  await db.seller.update({ where: { id: s.seller.id }, data: { timezone: "America/Los_Angeles" } });
  const mk = (kind, jurisdiction, expires) =>
    db.marketSellerCredential.create({
      data: { sellerId: s.seller.id, kind, issuer: "Issuer", jurisdiction, submittedBy: s.owner.id, status: "VERIFIED", verifiedAt: new Date("2027-01-02T12:00:00Z"), verifiedBy: admin.id, checkedSource: "lookup", checkedNote: "ok", expiresAt: day(expires) },
    });
  const lic = await mk("LICENSE", "TX", "2027-03-01");
  const tz = "America/Los_Angeles";
  const badges = (iso) => creds.loadSellerBadges(s.seller.id, tz, undefined, new Date(iso));
  // Read time: good until the end of 1 March in Los Angeles (08:00 UTC on the 2nd), with the row still saying VERIFIED.
  assert.equal((await badges("2027-03-02T07:59:59Z")).length, 1);
  assert.equal((await badges("2027-03-02T08:00:00Z")).length, 0);
  assert.equal((await db.marketSellerCredential.findUniqueOrThrow({ where: { id: lic.id } })).status, "VERIFIED", "the job hasn't run");
  const view = (await creds.listSellerCredentials(s.seller.id, tz, new Date("2027-03-02T08:00:00Z")))[0];
  assert.equal(view.status, "EXPIRED", "the seller's own list agrees");
  // The job: nothing at 31 days, 30 at 30 days, nothing again, 7 at 7 days, once, then expires.
  const run = (iso) => creds.runCredentialSweep({ now: new Date(iso), by: by(admin) });
  const mine = async () => mails.filter((m) => m.to === s.owner.email).length;
  let before = await mine();
  await run("2027-01-29T20:00:00Z");
  assert.equal(await mine(), before, "31 days out: no email");
  let r = await run("2027-01-30T20:00:00Z");
  assert.equal(r.warned30, 1);
  assert.equal(await mine(), before + 1);
  r = await run("2027-02-10T20:00:00Z");
  assert.deepEqual([r.warned30, r.warned7], [0, 0], "30 days isn't sent twice");
  r = await run("2027-02-22T20:00:00Z");
  assert.equal(r.warned7, 1);
  r = await run("2027-02-25T20:00:00Z");
  assert.equal(r.warned7, 0, "7 days isn't sent twice");
  assert.equal((await db.marketSellerCredential.findUniqueOrThrow({ where: { id: lic.id } })).status, "VERIFIED");
  r = await run("2027-03-02T07:59:00Z");
  assert.equal(r.expired, 0, "still the last good day in Los Angeles");
  r = await run("2027-03-02T08:01:00Z");
  assert.equal(r.expired, 1);
  assert.equal((await db.marketSellerCredential.findUniqueOrThrow({ where: { id: lic.id } })).status, "EXPIRED");
  assert.equal(await audits("market.credential.expired", lic.id), 1);
  r = await run("2027-03-03T08:01:00Z");
  assert.equal(r.expired, 0, "expired once");
  assert.ok(mails.some((m) => m.to === s.owner.email && /expired/i.test(m.subject)));
  // A job that was off for weeks sends only the 7 day notice, not both.
  const s2 = await shop();
  const c2 = await db.marketSellerCredential.create({
    data: { sellerId: s2.seller.id, kind: "INSURANCE", issuer: "I", submittedBy: s2.owner.id, status: "VERIFIED", verifiedBy: admin.id, verifiedAt: new Date("2027-01-02T12:00:00Z"), checkedSource: "l", checkedNote: "n", expiresAt: day("2027-06-10") },
  });
  const sent2 = mails.length;
  r = await run("2027-06-05T15:00:00Z");
  assert.equal(r.warned7, 1);
  assert.equal(mails.filter((m, i) => i >= sent2 && m.to === s2.owner.email).length, 1);
  assert.ok((await db.marketSellerCredential.findUniqueOrThrow({ where: { id: c2.id } })).expiryWarned7At);
});

test("categories that need a credential: listing checks, the attention list, and nothing is hidden or cancelled", { skip }, async () => {
  await setPolicy("LICENSE,INSURANCE", "admin_sets_date");
  const s = await shop();
  const parent = await db.marketCategory.create({ data: { slug: "reg-" + rnd(), name: "Regulated " + rnd(), requiresCredential: { kinds: ["LICENSE"] } } });
  const child = await db.marketCategory.create({ data: { slug: "reg-kid-" + rnd(), name: "Kid " + rnd(), parentId: parent.id } });
  const { listing } = await listed(s, { categoryId: child.id });
  const full = () => db.marketListing.findUniqueOrThrow({ where: { id: listing.id }, include: listingsLib.LISTING_INCLUDE });
  const problems = async () => listingsLib.listingReadiness(s.seller.id, await full());
  const wants = (list) => list.some((p) => /needs a checked license/.test(p));
  assert.equal(wants(await problems()), true, "a subcategory follows the category above it");
  assert.ok((await creds.listCredentialAttention()).some((a) => a.listingId === listing.id && a.missing.includes("LICENSE")));
  const sent = await creds.submitCredential(who(s), { kind: "LICENSE", issuer: "Board", jurisdiction: "TX" });
  assert.equal(wants(await problems()), true, "waiting for a check isn't enough");
  await creds.decideCredential(by(admin), admin.id, sent.id, { action: "verify", checkedSource: "Board lookup", checkedNote: "Active", expiresOn: "2099-01-01" });
  assert.equal(wants(await problems()), false);
  assert.ok(!(await creds.listCredentialAttention()).some((a) => a.listingId === listing.id));
  // Revoked: the listing is flagged to an admin and stays live. Nothing is cancelled.
  await creds.decideCredential(by(admin), admin.id, sent.id, { action: "revoke", note: "Board suspended it" });
  assert.equal(wants(await problems()), true);
  assert.ok((await creds.listCredentialAttention()).some((a) => a.listingId === listing.id));
  assert.equal((await full()).status, "APPROVED");
  const r = await creds.runCredentialSweep({ by: by(admin) });
  assert.ok(r.needAttention >= 1);
  assert.equal((await full()).status, "APPROVED");
  // A category with no requirement asks for nothing.
  const free = await db.marketCategory.create({ data: { slug: "free-" + rnd(), name: "Free " + rnd() } });
  const { listing: ok } = await listed(s, { categoryId: free.id });
  const okFull = await db.marketListing.findUniqueOrThrow({ where: { id: ok.id }, include: listingsLib.LISTING_INCLUDE });
  assert.equal(wants(await listingsLib.listingReadiness(s.seller.id, okFull)), false);
  assert.equal(rules.hasValidCredential({ timezone: "UTC", credentials: [] }, free, new Date()), true);
});

const place = (state) => db.territory.create({ data: { name: "Place " + rnd(), scope: "STATE", state } });
const licensed = (s, jurisdiction, over = {}) =>
  db.marketSellerCredential.create({ data: { sellerId: s.seller.id, kind: "LICENSE", issuer: "Board", jurisdiction, submittedBy: s.owner.id, status: "VERIFIED", verifiedBy: admin.id, verifiedAt: new Date("2027-01-02T12:00:00Z"), checkedSource: "lookup", checkedNote: "ok", expiresAt: day("2099-01-01"), ...over } });

test("a listing needs a license for every state it's offered in, and a live one can't grow into another", { skip }, async () => {
  await setPolicy("LICENSE,INSURANCE", "admin_sets_date");
  const s = await shop();
  const cat = await db.marketCategory.create({ data: { slug: "lic-" + rnd(), name: "Lic " + rnd(), requiresCredential: { kinds: ["LICENSE"] } } });
  const { listing } = await listed(s, { categoryId: cat.id });
  const [tx, ca, typo] = [await place("Texas"), await place("CA"), await place("Califronia")];
  const cover = async (...places) => {
    await db.marketListingTerritory.deleteMany({ where: { listingId: listing.id } });
    await db.marketListingTerritory.createMany({ data: places.map((t) => ({ listingId: listing.id, territoryId: t.id })) });
  };
  const problem = async () => (await listingsLib.listingReadiness(s.seller.id, await listingsLib.getListing(s.seller.id, listing.id))).find((p) => /checked license/.test(p)) ?? null;
  const flagged = async () => (await creds.listCredentialAttention()).some((a) => a.listingId === listing.id);
  await licensed(s, "TX");
  await cover(tx);
  assert.deepEqual([await problem(), await flagged()], [null, false]);
  await cover(ca);
  assert.match(await problem(), /Still missing: CA/);
  assert.equal(await flagged(), true, "the admin's list agrees");
  await cover(tx, ca);
  assert.match(await problem(), /Still missing: CA/);
  await cover(typo);
  assert.match(await problem(), /doesn't say which state/);
  // Live, licensed in Texas only: California is refused and nothing moves. Taking it on after a check is fine.
  await cover(tx);
  await rejects(listingsLib.setListingTerritories(who(s), listing.id, [tx.id, ca.id]), "credential_missing");
  await rejects(listingsLib.setListingTerritories(who(s), listing.id, [typo.id]), "credential_missing");
  assert.equal(await db.marketListingTerritory.count({ where: { listingId: listing.id } }), 1);
  await licensed(s, "CA");
  await listingsLib.setListingTerritories(who(s), listing.id, [tx.id, ca.id]);
  assert.equal(await problem(), null);
});

test("only the shop owner can send a credential, and only the owner's page gets the application hints", { skip }, async () => {
  await setPolicy("LICENSE,INSURANCE", "admin_sets_date");
  const s = await shop();
  const input = { kind: "LICENSE", issuer: "Board", jurisdiction: "TX" };
  for (const role of ["STAFF", "MANAGER"]) {
    const w = who(s);
    await rejects(creds.submitCredential({ ...w, ctx: { ...w.ctx, role } }, input), "credential_owner_only");
  }
  assert.equal(await db.marketSellerCredential.count({ where: { sellerId: s.seller.id } }), 0);
  await db.userApplication.create({ data: { userId: s.owner.id, email: s.owner.email, type: "PROVIDER", providerDetail: { create: { licenseNumber: "LIC-998877", insuranceCarrier: "SecretCarrier" } } } });
  const flag = { key: "market.enabled", value: "1" };
  const was = await db.setting.findUnique({ where: { key: flag.key } });
  await db.setting.upsert({ where: { key: flag.key }, create: flag, update: flag });
  try {
    for (const role of ["OWNER", "MANAGER", "STAFF"]) {
      let id = s.owner.id;
      if (role !== "OWNER") {
        id = (await user()).id;
        await db.sellerMember.create({ data: { sellerId: s.seller.id, userId: id, role } });
      }
      const page = loadServer("src/pages/account/seller/credentials.tsx", {
        ...stubs, "@/lib/auth": { authOptions: {} }, "next-auth": { getServerSession: async () => ({ user: { id, email: "x@example.test" } }) }, "next/router": { useRouter: () => ({}) },
        "@/components/account/AccountNav": { AccountNav: () => null }, "@/components/layout/SiteLayout": { SiteLayout: () => null },
      });
      const r = await page.getServerSideProps({ req: { headers: {}, socket: {} }, res: { setHeader() {} }, query: {}, params: {}, resolvedUrl: "/account/seller/credentials" });
      assert.ok(r.props, role + " can open the page: " + JSON.stringify(r));
      assert.equal(r.props.isOwner, role === "OWNER");
      if (role === "OWNER") assert.deepEqual([r.props.hints.licenseLast4, r.props.hints.insuranceCarrier], ["8877", "SecretCarrier"]);
      else assert.doesNotMatch(JSON.stringify(r.props), /8877|SecretCarrier/, role);
    }
  } finally {
    if (was) await db.setting.update({ where: { key: flag.key }, data: { value: was.value } });
    else await db.setting.delete({ where: { key: flag.key } });
  }
});

test("no expiry emails about a record a newer check already replaced", { skip }, async () => {
  const s = await shop();
  const mine = () => mails.filter((m) => m.to === s.owner.email).length;
  const run = (iso) => creds.runCredentialSweep({ now: new Date(iso), by: by(admin) });
  const old = await licensed(s, "TX", { expiresAt: day("2027-09-10") });
  const next = await licensed(s, "TX", { expiresAt: day("2028-09-10") });
  await licensed(s, "CA", { expiresAt: day("2029-09-10") });
  await run("2027-08-20T15:00:00Z");
  await run("2027-09-05T15:00:00Z");
  assert.equal(mine(), 0, "no reminders");
  await run("2027-09-12T15:00:00Z");
  assert.equal(mine(), 0, "no 'has expired' either");
  assert.equal((await db.marketSellerCredential.findUniqueOrThrow({ where: { id: old.id } })).status, "EXPIRED", "it's still marked");
  assert.equal(await audits("market.credential.expired", old.id), 1);
  // The California license doesn't replace the Texas one, so its own reminder goes out.
  await run("2028-09-05T15:00:00Z");
  assert.equal(mine(), 1);
  assert.ok((await db.marketSellerCredential.findUniqueOrThrow({ where: { id: next.id } })).expiryWarned7At);
});

test("a category can't ask for a credential sellers can't send yet, and a listing stuck behind one says why", { skip }, async () => {
  const s0 = { ...stubs, "@/lib/auth": { authOptions: {} }, "next-auth": { getServerSession: async () => null } };
  const cats = loadServer("src/lib/market/categories.ts", s0);
  const needs = (kinds) => ({ name: "Cat " + rnd(), requiresCredential: kinds });
  await setPolicy("LICENSE", null);
  await rejects(cats.createCategory(by(admin), needs(["LICENSE"]), true), "credential_checking_closed");
  await setPolicy(null, "admin_sets_date");
  await rejects(cats.createCategory(by(admin), needs(["LICENSE"]), true), "credential_checking_closed");
  await setPolicy("LICENSE", "admin_sets_date");
  const c = await cats.createCategory(by(admin), needs(["LICENSE"]), true);
  await rejects(cats.updateCategory(by(admin), c.id, { requiresCredential: ["LICENSE", "INSURANCE"] }, true), "credential_checking_closed");
  assert.deepEqual((await db.marketCategory.findUniqueOrThrow({ where: { id: c.id } })).requiresCredential, { kinds: ["LICENSE"] });
  // The policy is cleared later: the seller isn't sent to a closed form, and the requirement can still be taken off.
  await setPolicy(null, null);
  const s = await shop();
  const { listing } = await listed(s, { categoryId: c.id });
  const problems = await listingsLib.listingReadiness(s.seller.id, await listingsLib.getListing(s.seller.id, listing.id));
  const said = problems.find((p) => /checked license/.test(p));
  assert.match(said, /site owner hasn't opened license checks yet/);
  assert.doesNotMatch(said, /Send yours/);
  await assert.rejects(creds.submitCredential(who(s), { kind: "LICENSE", issuer: "Board", jurisdiction: "TX" }), /site owner hasn't opened/);
  await cats.updateCategory(by(admin), c.id, { requiresCredential: [] }, true);
  assert.equal((await db.marketCategory.findUniqueOrThrow({ where: { id: c.id } })).requiresCredential, null);
});
