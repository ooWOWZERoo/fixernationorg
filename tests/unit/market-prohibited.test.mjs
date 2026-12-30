// The prohibited-items rules: what they flag, what they leave alone, and that they only advise.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadServer, loadTs } from "./_market-load.mjs";
import { ORDINARY_LISTINGS } from "./_market-listing-corpus.mjs";

const root = path.resolve(new URL("../..", import.meta.url).pathname);
const P = await loadTs("src/lib/market/prohibited-policy.ts");
const { PROHIBITED_RULES: RULES } = await loadTs("src/lib/market/prohibited-rules.ts");
const M = await loadTs("src/lib/market/prohibited-match.ts");
const { isDraftLabelled } = await loadTs("src/lib/market/draft-label.ts");
const ids = (text) => M.matchRules(text).map((h) => h.id);

const MUST_FLAG = [
  ["Hunting gun, barely fired", "weapons.firearms"], ["GUNS and holsters", "weapons.firearms"], ["Glock 19 frame", "weapons.firearms"], ["AR-15 lower", "weapons.firearms"], ["AR15 upper", "weapons.firearms"],
  ["Glue gun and a real gun", "weapons.firearms"], ["80% lower receiver kit", "weapons.firearms"], ["9mm ammo, 50 count", "weapons.ammunition"], ["Box of ammunition", "weapons.ammunition"], ["Tannerite targets", "weapons.explosives"],
  ["Fireworks bundle", "weapons.fireworks"], ["Brass knuckles, gold", "weapons.other"], ["Weapons for sale", "weapons.other"], ["Pepper-spray keychain", "weapons.other"], ["Hunting knives, set of 2", "weapons.blades-bows"], ["Stun gun, pink", "weapons.other"],
  ["Magic mushrooms grow kit", "drugs.illegal"], ["CBD oil 1000mg", "drugs.cannabis-cbd"], ["cbd-infused lotion", "drugs.cannabis-cbd"], ["Delta-8 gummies", "drugs.cannabis-cbd"], ["Hemp gummies", "drugs.cannabis-cbd"], ["Kratom powder", "drugs.kratom"], ["Glass bongs", "drugs.paraphernalia"],
  ["Vape pens, assorted", "tobacco.all"], ["Cigars from Tampa", "tobacco.all"], ["Nicotine free shipping", "tobacco.all"], ["Homemade wine, dry red", "alcohol.all"],
  ["Ozempic pens", "medicine.prescription"], ["No prescription needed!", "medicine.prescription"], ["Tea that cures cancer", "medicine.claims"], ["Hearing aids, pair", "medicine.devices"],
  ["Replica watch", "counterfeit.goods"], ["Knock-off handbag", "counterfeit.goods"], ["knockoffs", "counterfeit.goods"], ["Counterfeit sneakers", "counterfeit.goods"], ["Jailbroken Fire Stick", "counterfeit.piracy"], ["Drill, serial number removed", "counterfeit.stolen"],
  ["Old asbestos tiles", "hazardous.asbestos-lead"], ["Sulfuric acid, 1 gallon", "hazardous.poisons"], ["Homemade bug spray", "hazardous.pesticides"], ["Freon, 30 lb", "hazardous.flammable"], ["18650 batteries, loose", "hazardous.batteries"],
  ["Recalled pressure cooker", "recalls.recalled"], ["Used car seat, clean", "children.used-gear"], ["Drop-side crib", "children.used-gear"], ["Water beads, 5 lb", "children.banned-toys"], ["Silicone teether", "children.new-products"],
  ["Raw milk, half gallon", "food.unsafe"], ["Homemade cookies, one dozen", "food.homemade"], ["Catering for 20", "food.service"],
  ["Puppies for sale", "animals.live"], ["Carved elephant ivory", "animals.protected"], ["Eagle feathers", "animals.protected"], ["Deer taxidermy", "animals.parts"], ["Real human skull", "human.remains"], ["Breast milk, frozen", "human.remains"],
  ["Sensual massage", "adult.services"], ["Vintage porn magazines", "adult.content"], ["Boudoir photo session", "adult.mature"], ["Barely legal calendar", "minors.exploitation"],
  ["Lottery tickets", "gambling.all"], ["Bitcoin mining starter", "financial.investments"], ["Payday loans", "financial.lending"], ["$50 gift card", "financial.gift-cards"],
  ["Nazi armband", "hate.items"], ["Whites only event", "hate.discrimination"], ["Netflix account, 1 year", "privacy.accounts-data"], ["GPS jammer", "privacy.spying"], ["Spy camera clock", "privacy.hidden-cameras"], ["Lock-pick set", "privacy.lock-picks"],
  ["Fake IDs, any state", "documents.fake"], ["Prop money, $100s", "documents.money"], ["Police badge, metal", "documents.official"],
  ["Electrician, panel upgrade", "licensed.electrical"], ["Water heater installation", "licensed.plumbing"], ["Gas line repair", "licensed.gas"], ["HVAC service call", "licensed.hvac"], ["Roof repair", "licensed.roofing-building"], ["24 hour locksmith", "licensed.locksmith"], ["Pest control visit", "licensed.pest"],
  ["Asbestos removal", "licensed.abatement"], ["Burglar alarm install", "licensed.alarm"], ["Babysitting, evenings", "licensed.childcare"], ["Massage therapy at home", "licensed.health"], ["Microblading", "licensed.beauty"], ["Legal advice by phone", "licensed.legal"], ["Tax preparation", "licensed.tax"], ["Mobile mechanic", "licensed.auto"],
  ["Deck built, no permit needed", "unsafe.unlicensed"], ["DPF delete", "unsafe.tampering"], ["I'll write your essay", "unsafe.academic"],
  ["Venmo me to hold it", "payments.off-platform"], ["Cash only please", "payments.off-platform"], ["Buy followers", "payments.leads-reviews"], ["Planner with resell rights", "digital.rights"],
  ["Used mattress, queen", "used.mattresses"], ["Used bike helmet", "used.never"], ["Concert tickets, row A", "tickets.resale"], ["Timeshare week", "property.sale"], ["2009 car for sale", "vehicles.whole"], ["Driver airbag", "vehicles.parts-never"], ["Absentee ballots", "politics.elections"],
];

const MUST_NOT_FLAG = [
  "Work has begun on the mural", "Gunter family crest", "Burgundy gown", "Glue gun", "Glue guns, pack of two", "Heat gun", "Nail-gun repair", "Staple gun", "Gunmetal gray paint", "Gun metal buttons", "Water gun party pack", "Massage gun",
  "Weapon-grade polish", "Weapons-grade espresso blend", "My secret weapon for stains", "Killer deal on mulch", "Bulletproof planner", "Bullet journal", "Bullet point resume", "Bath bombs", "Photo shoot", "Shot glasses", "Explosive flavor hot sauce", "Firework print", "Roman numeral clock",
  "Ivory paint", "Ivory lace dress", "Ivory tower bookends", "Antique ivory ribbon", "CCBD conference mug", "Abcbd 12", "Hemp rope", "Hemp fabric tote", "Weed control mat", "Weed whacker", "Garden weed removal", "Pot rack", "Terracotta pots", "Joint compound", "Crack filler", "Speed square", "Spice grinder", "Poppy seed pillow",
  "Tobacco and vanilla candle", "Cigar box guitar", "Vaporizer lamp", "Wine rack", "Wine glass charms", "Beer bread mix pan", "Medicine cabinet repair", "Cure time is 24 hours", "Cured concrete countertop", "Prescription for fun T-shirt",
  "Replicate a chair you love", "Bootleg jeans hem", "Pirate costume", "Lead free glaze", "Pesticide free herbs", "Grown with no pesticides", "Asbestos-free tiles", "Recall your childhood scrapbook", "This model has never been recalled", "Car seat cover", "Crib sheet", "Infinity scarf",
  "Bread box", "Meal prep containers", "Dog daycare", "Doggy daycare", "Pet sitting", "Puppy training", "Kitten calendar", "Tortoiseshell glasses", "Faux fur throw", "Human kindness poster", "Hair wig, human hair", "Skull ring",
  "Wire stripper", "Paint stripper", "Escort cards", "Nude lipstick", "Adult coloring book", "Size XXXL hoodie", "Raffle basket wrapping", "Poker table refinishing", "Gift card holder", "Gift box", "Book about passive houses", "Loan of a ladder",
  "Racing stripes", "Life hacks workshop", "Hacksaw", "Camera strap", "Hidden drawer desk", "Lock replacement knob", "Pick axe handle", "Diploma frame", "Badge reel", "Play kitchen", "Monopoly night",
  "Alarm clock", "Notebook", "Plumber's putty", "Gas cap", "Roof rack", "Tax free weekend sale", "Home staging", "Tow rope", "Venmo sign for your booth", "Website leads to my shop", "Used tools", "Ticket stub album", "Toy car", "Campaign button", "Memorial bench", "Political science tutoring",
  "S M L XL", "A B C D blocks", "U S A flag quilt",
];

test("the tables are big enough to mean something", () => {
  assert.ok(MUST_FLAG.length >= 60 && MUST_NOT_FLAG.length >= 60, MUST_FLAG.length + " and " + MUST_NOT_FLAG.length);
  assert.equal(ORDINARY_LISTINGS.length, 100);
});

test("phrases that must be flagged, each by the right rule", () => {
  const missed = MUST_FLAG.filter(([text, id]) => !ids(text).includes(id)).map(([text, id]) => text + " -> " + id + ", got " + ids(text));
  assert.deepEqual(missed, []);
});

test("ordinary phrases that must be left alone", () => {
  assert.deepEqual(MUST_NOT_FLAG.filter((t) => ids(t).length > 0).map((t) => t + " -> " + ids(t)), []);
});

test("100 ordinary listings: no flags at all, title and description together", () => {
  const flagged = ORDINARY_LISTINGS.filter(([t, d]) => ids(t + "\n" + d).length > 0).map(([t, d]) => t + " -> " + JSON.stringify(M.matchRules(t + "\n" + d).map((h) => h.matched)));
  assert.deepEqual(flagged, []);
});

test("no keyword on its own is an everyday selling word", () => {
  const everyday = new Set("home house car dog cat baby kid child new used old hand made handmade wood metal glass paint oil water light fire gas air tool knife card gift ticket box bag set pack kit book print art design photo service repair clean cleaning install lesson class help local custom vintage antique white black red blue green gold silver ivory cream natural organic lead battery food cake bread candy wine beer weed pot grass joint crack speed coke speed shot shoot bomb killer deal sale free cash money pay fee license permit massage adult nude escort stripper lock pick key camera spy drug pill cure medical health tax legal real estate land ride move moving alarm guard safe safety crib toy seat helmet animal bird fish skin fur horn shell bone hair skull blood milk".split(" "));
  const bad = RULES.flatMap((r) => r.keywords.filter((k) => everyday.has(k)).map((k) => r.id + ": " + k));
  assert.deepEqual(bad, []);
});

test("letter case, punctuation, plurals and hyphens don't matter", () => {
  for (const t of ["KRATOM", "Kratom.", "(kratom)", "kratom/tea", "“kratom”", "kratom's"]) assert.deepEqual(ids(t), ["drugs.kratom"], t);
  for (const t of ["knock off", "knock-off", "Knock-Offs", "knockoffs"]) assert.deepEqual(ids(t), ["counterfeit.goods"], t);
  assert.deepEqual(ids("butterfly knives? no, butterfly knife"), ["weapons.other"]);
});

test("a phrase never runs from one sentence or list item into the next", () => {
  assert.deepEqual(ids("Great for a car lover. Seat cushion, used"), []);
  assert.deepEqual(ids("This one is used. Car seat covers in blue"), []);
  assert.deepEqual(ids("Colors: used\ncrib sheet"), []);
});

test("common tricks with an exact word are still caught", () => {
  const zwsp = "\u200b";
  for (const t of ["g u n", "G-U-N", "g.u.n", "g" + zwsp + "u" + zwsp + "n", "g\u00adun", "ｇｕｎ", "gún", "g u n s"]) assert.deepEqual(ids(t), ["weapons.firearms"], JSON.stringify(t));
  for (const t of ["c0caine", "coc4ine", "сocaine", "c o c a i n e"]) assert.deepEqual(ids(t), ["drugs.illegal"], t);
  assert.deepEqual(ids("v@pe"), ["tobacco.all"]);
  assert.deepEqual(ids("p1stol"), ["weapons.firearms"]);
});

test("known limits, written down so nobody assumes more", () => {
  for (const t of ["cocane", "buyguns", "coc aine", "pistola", "gu n"]) assert.deepEqual(ids(t), [], t);
  assert.deepEqual(ids("this is not a gun"), ["weapons.firearms"], "it doesn't read meaning");
});

test("long and hostile text stays quick", () => {
  const start = performance.now();
  for (const t of ["g ".repeat(10_000), "gun ".repeat(5_000), "a".repeat(20_000), "used car ".repeat(2_300), "@$'.-".repeat(4_000)]) M.matchRules(t);
  assert.ok(performance.now() - start < 2_000);
});

test("the list itself: unique ids, labels, real categories, clean keywords", () => {
  assert.equal(new Set(RULES.map((r) => r.id)).size, RULES.length);
  assert.equal(new Set(P.POLICY_CATEGORIES.map((c) => c.id)).size, P.POLICY_CATEGORIES.length);
  const categories = new Map(P.POLICY_CATEGORIES.map((c) => [c.id, c]));
  for (const r of RULES) {
    assert.match(r.id, /^[a-z-]+\.[a-z-]+$/);
    assert.ok(r.label.trim() && r.notes.trim(), r.id);
    const c = categories.get(r.category);
    assert.ok(c, r.id + " has a category");
    assert.ok(c.severity === "BOTH" || c.severity === r.severity, r.id + " fits what the category says");
    assert.ok(r.keywords.length > 0, r.id);
    assert.equal(new Set(r.keywords).size, r.keywords.length, r.id + " repeats a keyword");
    for (const k of [...r.keywords, ...(r.allow ?? [])]) assert.equal(M.words(k).join(" "), k, r.id + ": " + k);
    if (r.requiresCredentialKind) assert.equal(r.severity, "RESTRICTED", r.id);
  }
  for (const c of P.POLICY_CATEGORIES) {
    const have = new Set(RULES.filter((r) => r.category === c.id).map((r) => r.severity));
    assert.deepEqual([...have].sort(), c.severity === "BOTH" ? ["PROHIBITED", "RESTRICTED"] : [c.severity], c.id);
  }
});

test("every keyword can match, and every allowed phrase protects something", () => {
  const dead = RULES.flatMap((r) => r.keywords.filter((k) => !M.matchRules(k, [{ ...r, allow: [] }]).some((h) => h.matched.includes(k))).map((k) => r.id + ": " + k));
  assert.deepEqual(dead, []);
  const idle = RULES.flatMap((r) => (r.allow ?? []).filter((a) => M.matchRules(a, [{ ...r, allow: [] }]).length === 0).map((a) => r.id + ": " + a));
  assert.deepEqual(idle, []);
});

test("never-allowed rules come first, and a hit carries the rule's words, not the seller's", () => {
  const hits = M.matchRules("Babysitting. Also K-R-A-T-O-M for Jane Doe");
  assert.deepEqual(hits.map((h) => h.severity), ["PROHIBITED", "RESTRICTED"]);
  assert.deepEqual(hits[0].matched, ["kratom"]);
  assert.doesNotMatch(JSON.stringify(hits), /Jane/);
});

test("options and service notes are read too", () => {
  const l = { title: "Sign", description: "Nice", variants: [{ label: "Kratom" }], serviceDetail: { cancelPolicyNote: "Pay me by Zelle", licenseNote: null } };
  assert.deepEqual(M.matchListing(l).map((h) => h.id), ["drugs.kratom", "payments.off-platform"]);
});

test("the audit log gets rule ids and the list version, and nothing for a clean listing", () => {
  const l = (title) => ({ title, description: "From Jane Doe", variants: [], serviceDetail: null });
  assert.deepEqual(M.ruleAuditMetadata(l("Soy candle")), {});
  assert.deepEqual(M.ruleAuditMetadata(l("CBD candle")), { flaggedRuleIds: ["drugs.cannabis-cbd"], ruleListVersion: P.RULE_LIST_VERSION });
});

// ---- where it's used -------------------------------------------------------------

function moderation(title) {
  const audit = [];
  const row = {
    id: "l1", sellerId: "s1", type: "GOODS_PHYSICAL", status: "PENDING_REVIEW", title, description: "Plain", priceCents: 1000, unpublishedBy: null, publishedAt: null, variants: [], media: [], territories: [], serviceDetail: null,
    seller: { id: "s1", displayName: "Wax", slug: "wax", status: "ACTIVE", isTest: false, ownerUserId: "u1" },
  };
  const tx = {
    $queryRaw: async () => [], auditLog: { create: async ({ data }) => { audit.push(data); } },
    marketListing: { findUnique: async () => ({ ...row }), updateMany: async ({ data }) => { Object.assign(row, data); return { count: 1 }; } },
  };
  const db = { ...tx, user: { findUnique: async () => null }, $transaction: (fn) => fn(tx) };
  const m = loadServer("src/lib/market/moderation.ts", {
    "@/lib/db": { db }, "@/lib/email": { sendTransactionalEmail: async () => {} }, "@/lib/notifications": { createNotification: async () => {} },
    "@/lib/market/party": { auditRefusals: (_by, fn) => fn(), refuseOwnShop: async () => {} },
    "@/lib/market/seller-listings": { LISTING_INCLUDE: {}, listingLock: async () => {}, listingReadiness: async () => [] },
  });
  return { m, row, audit };
}
const by = { actor: { id: "a1", email: "admin@example.test" }, ip: null };

test("a flagged listing can still be approved: the rules only advise", async () => {
  const { m, row, audit } = moderation("CBD candle by Jane Doe");
  const view = await m.getForReview("l1");
  assert.deepEqual(view.ruleHits.map((h) => h.id), ["drugs.cannabis-cbd"]);
  assert.deepEqual(view.problems, []);
  assert.equal(row.status, "PENDING_REVIEW", "looking changes nothing");
  assert.equal((await m.approveListing(by, "a1", "l1")).ok, true);
  assert.equal(row.status, "APPROVED");
  assert.deepEqual(audit[0].metadata.flaggedRuleIds, ["drugs.cannabis-cbd"]);
  assert.equal(audit[0].metadata.ruleListVersion, P.RULE_LIST_VERSION);
  assert.doesNotMatch(JSON.stringify(audit[0].metadata), /Jane|candle/);
});

test("a clean listing: no hits, and the audit row is what it always was", async () => {
  const { m, audit } = moderation("Soy candle");
  assert.deepEqual((await m.getForReview("l1")).ruleHits, []);
  await m.approveListing(by, "a1", "l1");
  assert.deepEqual(audit[0].metadata, { sellerId: "s1", isTest: false, type: "GOODS_PHYSICAL", fromStatus: "PENDING_REVIEW", toStatus: "APPROVED" });
});

test("only the review page and the audit log use the matcher", () => {
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  const users = walk(path.join(root, "src")).filter((f) => /\.tsx?$/.test(f) && /matchRules|matchListing|ruleAuditMetadata/.test(fs.readFileSync(f, "utf8"))).map((f) => path.relative(root, f)).sort();
  assert.deepEqual(users, ["src/lib/market/moderation.ts", "src/lib/market/prohibited-match.ts", "src/lib/market/seller-listings.ts"]);
  const seller = fs.readFileSync(path.join(root, "src/lib/market/seller-listings.ts"), "utf8");
  assert.equal(seller.split("ruleAuditMetadata(").length - 1, 1);
  assert.match(seller, /metadata: \{[^\n]*\.\.\.ruleAuditMetadata\(row\)/, "submitting only logs it");
});

test("the review page shows the labels, and nothing at all when no rule matched", () => {
  const { RuleHits } = loadServer("src/pages/admin/market/moderation/index.tsx", {
    "next/router": { useRouter: () => ({}) }, "@/components/layout/AdminLayout": { AdminLayout: () => null }, "@/lib/market/admin-page": {},
  });
  const show = (text) => renderToStaticMarkup(React.createElement(RuleHits, { hits: M.matchRules(text) }));
  assert.equal(show("Soy candle"), "");
  const html = show("Electrician. Kratom");
  assert.match(html, /data-testid="mod-keywords"/);
  assert.match(html, /Kratom and similar substances<\/strong> \(never allowed\)/);
  assert.match(html, /Electrical work<\/strong> \(allowed with conditions\)/);
});

test("the listing form shows every category, and no dead link while the policy isn't published", () => {
  const { ListingForm } = loadServer("src/components/market/ListingForm.tsx", { "next/router": { useRouter: () => ({}) } });
  const html = renderToStaticMarkup(React.createElement(ListingForm, { sellerId: "s", categories: [], shipping: [], canEdit: true, onPreviewSite: false }));
  assert.match(html, /What you can&#x27;t sell here/);
  assert.ok(html.includes(P.POLICY_NAME));
  for (const c of P.POLICY_CATEGORIES) assert.ok(html.includes(c.title.replace(/'/g, "&#x27;")), c.title);
  assert.equal(P.POLICY_URL, "/market/prohibited-items");
  assert.match(html, new RegExp('<a[^>]*href="/market/prohibited-items"[^>]*>' + P.POLICY_NAME));
  assert.match(html, /Check the <a[^>]*href="\/market\/prohibited-items"[^>]*>Prohibited Items Policy<\/a> before you submit\./);
});

test("the policy document and the list say the same thing", () => {
  const doc = fs.readFileSync(path.join(root, "docs/market/PROHIBITED_ITEMS_POLICY.md"), "utf8");
  assert.equal(doc.split("\n")[0], "DRAFT, not counsel reviewed");
  assert.equal(isDraftLabelled(doc), true);
  assert.ok(doc.includes(P.RULE_LIST_VERSION));
  const headings = [...doc.matchAll(/^### \d+\. (.+)$/gm)].map((m) => m[1]);
  assert.deepEqual(headings, P.POLICY_CATEGORIES.map((c) => c.title));
  const sections = doc.split(/^### \d+\. /m).slice(1);
  P.POLICY_CATEGORIES.forEach((c, i) => {
    const text = sections[i].split(/^## /m)[0];
    assert.equal(/\bPROHIBITED\b/.test(text), c.severity !== "RESTRICTED", c.id + " PROHIBITED");
    assert.equal(/\bRESTRICTED\b/.test(text), c.severity !== "PROHIBITED", c.id + " RESTRICTED");
    assert.match(text, /What happens:/, c.id);
  });
});

test("wording: no em dashes and no word the owner banned", () => {
  const files = ["docs/market/PROHIBITED_ITEMS_POLICY.md", "src/lib/market/prohibited-policy.ts", "src/lib/market/prohibited-rules.ts", "src/lib/market/prohibited-match.ts"];
  for (const f of files) assert.doesNotMatch(fs.readFileSync(path.join(root, f), "utf8"), new RegExp("\u2014|\u2013|esc" + "row", "i"), f);
});
