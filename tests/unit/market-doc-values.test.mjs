// Document values (SP-M6b): the registry, filling in the markers, the production refusal, and the final texts.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { loadServer, loadTs } from "./_market-load.mjs";

const core = await loadTs("src/lib/market/doc-values-core.ts");
const { DOC_VALUE_DEFS, DOC_VALUE_KEYS, auditableValues, docValueKey, docValueStates, fillDocument, findTokens, hasUnfilledPlaceholder, parseDocValue, unfilledMessage } = core;
const { scrubMetadata } = await loadTs("src/lib/market/scrub.ts");
const { isMarketSettingKey } = await loadTs("src/lib/market/flags-core.ts");
const { isDraftLabelled } = await loadTs("src/lib/market/draft-label.ts");

const rowsFor = (o) => Object.entries(o).map(([k, value]) => ({ key: docValueKey(k), value }));
const finalText = (name) => fs.readFileSync(new URL("../../docs/market/final/" + name + ".md", import.meta.url), "utf8");
/** Each document kind and the file its text is in. */
const FINALS = { SELLER_AGREEMENT: "SELLER_AGREEMENT", BUYER_TERMS: "BUYER_TERMS", BUYER_PROTECTION: "BUYER_PROTECTION", PROHIBITED_ITEMS: "PROHIBITED_ITEMS_POLICY" };

test("every recommended value passes its own check, and the open owner decisions have none", () => {
  for (const key of DOC_VALUE_KEYS) {
    const d = DOC_VALUE_DEFS[key];
    if (d.defaultValue !== null) assert.deepEqual(parseDocValue(key, d.defaultValue), { ok: true, stored: d.defaultValue }, key);
    assert.ok(d.label && d.help, key);
    assert.equal(/\u2014|escrow/i.test(d.label + d.help + d.defaultValue), false, key);
    assert.equal(isMarketSettingKey(docValueKey(key)), true, key);
  }
  for (const key of ["legalEntity", "legalNoticeAddress", "effectiveDate", "governingState", "venueCountyState", "closedShopMoneyRule", "prohibitedContact", "prohibitedUrgentContact"]) assert.equal(DOC_VALUE_DEFS[key].defaultValue, null, key);
  assert.equal(DOC_VALUE_DEFS.prohibitedPolicyUrl.defaultValue, "https://fixernation.org/market/prohibited-items");
  assert.deepEqual(fillDocument("See {{prohibitedPolicyUrl}}.", []), { ok: false, missing: ["prohibitedPolicyUrl"], unknown: [] }, "the recommendation is never filled in by itself");
});

test("days, dates and text are checked", () => {
  for (const good of ["1", "30", "3650", " 7 "]) assert.deepEqual(parseDocValue("sellerAddressDeletionDays", good), { ok: true, stored: good.trim() });
  for (const bad of ["0", "3651", "-1", "7.5", "07", "1e2", "ten", "", null, undefined]) assert.equal(parseDocValue("sellerAddressDeletionDays", bad).ok, false, String(bad));
  assert.deepEqual(parseDocValue("effectiveDate", "2028-02-29"), { ok: true, stored: "2028-02-29" });
  for (const bad of ["2027-02-29", "2027-13-01", "1/2/2027", "2027-1-2", "soon"]) assert.equal(parseDocValue("effectiveDate", bad).ok, false, bad);
  assert.deepEqual(parseDocValue("legalEntity", "  Acme & Co. (NY) {x}  "), { ok: true, stored: "Acme & Co. (NY) {x}" });
  assert.equal(parseDocValue("legalEntity", "x".repeat(600)).ok, true);
  for (const bad of ["   ", "x".repeat(601), "a {{b", "a }} b", "<b>Acme</b>", "Acme</p", "a\nb", "[OWNER TO FILL: name]"]) assert.equal(parseDocValue("legalEntity", bad).ok, false, bad.slice(0, 30));
  for (const key of ["legalEntity", "sellerLiabilityCap"]) assert.match(parseDocValue(key, "Acme \u2014 the shop").problem, /em dash/);
});

test("only exact markers count as markers", () => {
  assert.deepEqual(findTokens("{{legalEntity}} and {{effectiveDate}}, {{legalEntity}}"), ["legalEntity", "effectiveDate"]);
  const lookalikes = "{legalEntity} {{ legalEntity }} {{legal-entity}} {{{legalEntity}}} {{{legalEntity}} {{legalEntity}}} {{}} { {legalEntity} } {{legalEntity} legalEntity";
  assert.deepEqual(findTokens(lookalikes), []);
  assert.deepEqual(fillDocument(lookalikes, rowsFor({ legalEntity: "Acme" })), { ok: true, body: lookalikes, used: {} });
});

test("markers are filled in one pass, repeats included, and the rest of the text is untouched", () => {
  const body = "  {{legalEntity}} on {{effectiveDate}}.\r\n{{legalEntity}}\n\n";
  // $& and $1 mean something to String.replace, and must not here.
  const filled = fillDocument(body, rowsFor({ legalEntity: "A$& $1 Co", effectiveDate: "2027-01-15", governingState: "New York" }));
  assert.deepEqual(filled, { ok: true, body: "  A$& $1 Co on 2027-01-15.\r\nA$& $1 Co\n\n", used: { legalEntity: "A$& $1 Co", effectiveDate: "2027-01-15" } });
});

test("a missing, unusable or unknown marker refuses the text and is named, with no fallback", () => {
  const r = fillDocument("{{sellerAddressDeletionDays}} {{legalEntity}} {{effectiveDate}} {{toString}} {{nope}}", rowsFor({ legalEntity: "Acme", effectiveDate: "someday" }));
  assert.deepEqual(r, { ok: false, missing: ["sellerAddressDeletionDays", "effectiveDate"], unknown: ["toString", "nope"] });
  const text = unfilledMessage(r.missing, r.unknown);
  assert.match(text, /^Set these first: Days a seller may keep a buyer's address, Effective date\./);
  assert.ok(text.includes("{{nope}}") && !text.includes("Company legal name"));
  assert.equal(fillDocument("{{nope}}", []).ok, false);
});

test("the admin screen shows unset values as unset, next to the recommendation", () => {
  const states = docValueStates(rowsFor({ legalEntity: "Acme", effectiveDate: "someday" }));
  assert.equal(states.length, DOC_VALUE_KEYS.length);
  assert.deepEqual(states.filter((s) => s.configured).map((s) => s.key), ["legalEntity"]);
  assert.ok(states.find((s) => s.key === "effectiveDate").problem);
  const days = states.find((s) => s.key === "sellerAddressDeletionDays");
  assert.deepEqual([days.stored, days.recommended, days.problem], [null, "30", null]);
});

test("the audit log keeps the values used, but only the name of the legal notice address", () => {
  const meta = scrubMetadata({ values: auditableValues({ sellerAddressDeletionDays: "30", legalNoticeAddress: "1 Main St" }) });
  assert.deepEqual(meta, { values: [{ key: "sellerAddressDeletionDays", value: "30" }, { key: "legalNoticeAddress" }] });
});

test("the final texts use only known markers, match the registry, and have no blanks or draft line left", () => {
  for (const [name, file] of Object.entries(FINALS)) {
    const text = finalText(file);
    const tokens = findTokens(text);
    assert.deepEqual([...tokens].sort(), DOC_VALUE_KEYS.filter((k) => DOC_VALUE_DEFS[k].usedIn.includes(name)).sort(), name);
    assert.equal(/OWNER TO FILL|PUBLISHED TEXT/.test(text), false, name);
    assert.equal(isDraftLabelled(text), false, name);
    // No near-miss such as {{ legalEntity }} that would be left in the text.
    const filled = fillDocument(text, tokens.map((k) => ({ key: docValueKey(k), value: { days: "30", date: "2027-01-15" }[DOC_VALUE_DEFS[k].kind] ?? "Something" })));
    assert.equal(filled.ok && !hasUnfilledPlaceholder(filled.body) && !filled.body.includes("}}"), true, name);
  }
});

test("production refuses to publish a draft with blanks left in it, and Preview doesn't", async () => {
  const publish = async (env, over) => {
    const doc = { id: "d1", kind: "BUYER_TERMS", version: 1, status: "DRAFT", title: "Terms", body: "Final text.", ...over };
    const tx = {
      $queryRaw: async () => [], auditLog: { create: async () => {} },
      marketDocument: { findUnique: async () => doc, findUniqueOrThrow: async () => doc, findMany: async () => [], updateMany: async () => {}, update: async ({ data }) => Object.assign(doc, data) },
    };
    const lib = loadServer("src/lib/market/documents.ts", { "@/lib/db": { db: { ...tx, $transaction: (fn) => fn(tx) } } });
    const saved = process.env.VERCEL_ENV;
    process.env.VERCEL_ENV = env;
    try { await lib.publishDocument("d1", { actor: { id: "u1", email: null }, ip: null }); return doc.status; } catch (err) { return err.code + ":" + doc.status; }
    finally { if (saved === undefined) delete process.env.VERCEL_ENV; else process.env.VERCEL_ENV = saved; }
  };
  const blanks = [{ body: "By [OWNER TO FILL: name]." }, { body: "By {{legalEntity}}." }, { body: "By {{ legalEntity }}." }, { title: "Terms {{effectiveDate}}" }];
  for (const over of blanks) {
    assert.equal(await publish("production", over), "document_unfilled:DRAFT", JSON.stringify(over));
    assert.equal(await publish("preview", over), "PUBLISHED", JSON.stringify(over));
  }
  assert.equal(await publish("production", {}), "PUBLISHED");
});

test("production refuses to publish a draft-labelled text, so it can't replace a usable version, and Preview still can", async () => {
  const publish = async (env, over) => {
    const doc = { id: "d1", kind: "BUYER_TERMS", version: 2, status: "DRAFT", title: "Terms", body: "Final text.", ...over };
    const retired = [];
    const tx = {
      $queryRaw: async () => [], auditLog: { create: async () => {} },
      marketDocument: { findUnique: async () => doc, findUniqueOrThrow: async () => doc, findMany: async () => [{ id: "old", version: 1 }], updateMany: async () => { retired.push("old"); }, update: async ({ data }) => Object.assign(doc, data) }
    };
    const lib = loadServer("src/lib/market/documents.ts", { "@/lib/db": { db: { ...tx, $transaction: (fn) => fn(tx) } } });
    const saved = process.env.VERCEL_ENV;
    process.env.VERCEL_ENV = env;
    try { await lib.publishDocument("d1", { actor: { id: "u1", email: null }, ip: null }); return doc.status + ":" + retired.length; } catch (err) { return err.code + ":" + retired.length; }
    finally { if (saved === undefined) delete process.env.VERCEL_ENV; else process.env.VERCEL_ENV = saved; }
  };
  for (const over of [{ body: "**DRAFT, not counsel reviewed.**\n\nText." }, { body: "DRAFT, not counsel reviewed.\nText." }, { title: "DRAFT, not counsel reviewed. Terms" }]) {
    assert.equal(await publish("production", over), "document_draft_label:0", JSON.stringify(over));
    assert.equal(await publish("preview", over), "PUBLISHED:1", JSON.stringify(over));
  }
  assert.equal(await publish("production", {}), "PUBLISHED:1");
});
