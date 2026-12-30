// The Prohibited Items Policy document against a real Postgres. Skipped without MARKET_TEST_PG_URL (see _market-db.mjs).
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { connect, db, disconnect, rnd, skip, stubs, user } from "./_market-db.mjs";
import { loadServer } from "./_market-load.mjs";

const OTHERS = ["SELLER_AGREEMENT", "BUYER_TERMS", "BUYER_PROTECTION"];
const KIND = "PROHIBITED_ITEMS";
const VALUE = "market.docvalue.prohibitedContact";
let by;
before(async () => {
  await connect();
  if (skip) return;
  const boss = await user();
  by = { actor: { id: boss.id, email: boss.email }, ip: null };
});
after(disconnect);

test("the policy is drafted, published and replaced on its own version count, and touches nothing else", { skip }, async () => {
  const undo = new Error("undo");
  // Always rolled back, so the versions other test files see don't change.
  await assert.rejects(db.$transaction(async (tx) => {
    // documents.ts opens its own transactions; here they all run inside this one.
    const inside = new Proxy(tx, { get: (t, k) => (k === "$transaction" ? (work) => (typeof work === "function" ? work(inside) : Promise.all(work)) : t[k]) });
    const own = { ...stubs, "@/lib/db": { db: inside } };
    const docs = loadServer("src/lib/market/documents.ts", own);
    const draft = (kind, body) => docs.createDocumentDraft({ kind, title: "T " + rnd(), body }, by);
    const max = async (kind) => (await tx.marketDocument.aggregate({ where: { kind }, _max: { version: true } }))._max.version ?? 0;

    for (const kind of OTHERS) await docs.publishDocument((await draft(kind, "Text of " + kind)).id, by);
    const others = () => tx.marketDocument.findMany({ where: { kind: { in: OTHERS } }, orderBy: { id: "asc" } });
    const gate = async () => (await loadServer("src/lib/market/launch-gate.ts", { ...own, "@/lib/market/readiness": { staticReadiness: () => ({ keyMode: "test", webhookSecretPresent: true }), runReadinessProbes: async () => ({ connect: "unknown", tax: "unknown" }) } }).loadGateEvidence({ probe: false })).find((e) => e.item === 4);
    const [othersBefore, gateBefore, start] = [await others(), await gate(), await max(KIND)];

    await tx.setting.deleteMany({ where: { key: VALUE } });
    await assert.rejects(draft(KIND, "Ask {{prohibitedContact}}."), (e) => /Contact for prohibited items questions/.test(e.message));
    await tx.setting.create({ data: { key: VALUE, value: "help@example.test" } });
    const one = await draft(KIND, "Ask {{prohibitedContact}}.");
    assert.deepEqual([one.version, one.status, one.body], [start + 1, "DRAFT", "Ask help@example.test."]);
    assert.equal(one.bodyHash, createHash("sha256").update(one.body).digest("hex"));
    assert.notEqual((await docs.latestProhibitedPolicy())?.id, one.id, "a draft isn't shown");

    await docs.publishDocument(one.id, by);
    assert.equal((await docs.latestProhibitedPolicy()).id, one.id);
    // Another kind's new version doesn't use up a number here.
    const spare = await draft("BUYER_TERMS", "Unpublished.");
    const two = await draft(KIND, "Second version.");
    assert.equal(two.version, start + 2);
    assert.deepEqual((await docs.publishDocument(two.id, by)).retiredVersions, [one.version]);
    assert.equal((await docs.latestProhibitedPolicy()).id, two.id);
    assert.equal((await tx.marketDocument.findUniqueOrThrow({ where: { id: one.id } })).status, "RETIRED");
    const audits = await tx.auditLog.findMany({ where: { actorId: by.actor.id, resourceId: { in: [one.id, two.id] } } });
    assert.deepEqual(audits.map((a) => a.action + " " + a.metadata.kind).sort(), ["market.document.drafted " + KIND, "market.document.drafted " + KIND, "market.document.published " + KIND, "market.document.published " + KIND]);

    assert.deepEqual((await others()).filter((d) => d.id !== spare.id), othersBefore);
    assert.deepEqual(await gate(), gateBefore);
    assert.deepEqual(gateBefore.checks[0].state, "met");
    throw undo;
  }, { timeout: 30_000 }), (err) => { if (err !== undo) throw err; return true; });
});
