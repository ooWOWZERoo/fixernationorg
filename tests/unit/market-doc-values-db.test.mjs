// Document values against a real Postgres: saving, who may, the audit rows, and drafts made from them.
// Skipped without MARKET_TEST_PG_URL (see _market-db.mjs).
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { connect, db, disconnect, rnd, skip, stubs, user } from "./_market-db.mjs";
import { loadServer } from "./_market-load.mjs";

const sha = (text) => createHash("sha256").update(text, "utf8").digest("hex");
const PREFIX = "market.docvalue.";
const clear = () => db.setting.deleteMany({ where: { key: { startsWith: PREFIX } } });
let boss;
before(async () => {
  await connect();
  if (skip) return;
  await clear();
  boss = await user();
});
after(async () => {
  if (!skip) await clear();
  await disconnect();
});

async function call(route, role, method, body) {
  const { default: handler } = loadServer("src/pages/api/admin/market/" + route + ".ts", {
    ...stubs, "@/lib/auth": { authOptions: {} }, "next-auth": { getServerSession: async () => ({ user: { id: boss.id, email: boss.email, adminRole: role } }) },
  });
  const res = { statusCode: 200, setHeader() {}, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  await handler({ method, body, headers: {}, query: {} }, res);
  return res;
}
const set = (key, value, role = "SUPER_ADMIN") => call("doc-values", role, "POST", { key, value });
const draft = (body) => call("documents/index", "ADMIN", "POST", { kind: "BUYER_PROTECTION", title: "T " + rnd(), body });
const audits = (action) => db.auditLog.findMany({ where: { action, actorId: boss.id }, orderBy: { createdAt: "asc" } });

test("only a Super Admin saves a value, and every change has an audit row with before and after", { skip }, async () => {
  assert.equal((await set("legalEntity", "Acme", "ADMIN")).statusCode, 403);
  assert.equal((await set("legalEntity", "Acme", "NONE")).statusCode, 403);
  assert.equal((await call("doc-values", "ADMIN", "GET")).body.canEdit, false);
  const { changeDocValue } = loadServer("src/lib/market/doc-values.ts", stubs);
  await assert.rejects(changeDocValue("legalEntity", "Acme", { actor: { id: boss.id, email: null, adminRole: "ADMIN" }, ip: null }), (e) => e.code === "doc_value_super_admin_only");
  assert.equal(await db.setting.count({ where: { key: { startsWith: PREFIX } } }), 0);

  assert.equal((await set("legalEntity", " Acme LLC ")).body.values.find((v) => v.key === "legalEntity").stored, "Acme LLC");
  assert.equal((await set("legalEntity", "Acme LLC")).body.changed, false);
  await set("legalEntity", "Acme Inc");
  await set("legalEntity", null);
  await set("legalNoticeAddress", "1 Main St, legal@example.test");
  assert.equal((await set("effectiveDate", "someday")).statusCode, 400);
  assert.equal((await set("market.enabled", "1")).statusCode, 400);
  const row = (k, from, to) => ({ key: PREFIX + k, from, to });
  const rows = await audits("market.docvalue.changed");
  assert.deepEqual(rows.map((a) => a.metadata), [row("legalEntity", null, "Acme LLC"), row("legalEntity", "Acme LLC", "Acme Inc"), row("legalEntity", "Acme Inc", null), row("legalNoticeAddress", null, "(not recorded)")]);
});

test("a draft stores and hashes the filled-in text, and refuses while a value is missing", { skip }, async () => {
  await clear();
  await set("sellerAddressDeletionDays", "45");
  await set("legalNoticeAddress", "1 Main St");
  const text = "By {{legalEntity}}, {{sellerAddressDeletionDays}} days, {{legalNoticeAddress}}. {{legalEntity}}";
  const count = () => db.marketDocument.count({ where: { createdBy: boss.id } });
  const refused = await draft(text);
  assert.deepEqual([refused.statusCode, refused.body.error], [400, "Set these first: Company legal name."]);
  assert.equal((await draft("{{notAValue}}")).statusCode, 400);
  assert.equal(await count(), 0);
  assert.equal((await audits("market.document.drafted")).length, 0);

  await set("legalEntity", "Acme LLC");
  const { statusCode, body } = await draft(text);
  assert.equal(statusCode, 201);
  const saved = await db.marketDocument.findUniqueOrThrow({ where: { id: body.document.id } });
  const expected = "By Acme LLC, 45 days, 1 Main St. Acme LLC";
  assert.deepEqual([saved.body, saved.bodyHash, saved.createdBy, saved.status], [expected, sha(expected), boss.id, "DRAFT"]);
  const [audit] = await audits("market.document.drafted");
  assert.deepEqual([audit.resourceId, audit.metadata.bodyHash, audit.metadata.values], [saved.id, saved.bodyHash, [{ key: "legalEntity", value: "Acme LLC" }, { key: "sellerAddressDeletionDays", value: "45" }, { key: "legalNoticeAddress" }]]);

  // A later change to a value leaves the saved text alone.
  await set("legalEntity", "Other Co");
  assert.equal((await db.marketDocument.findUniqueOrThrow({ where: { id: saved.id } })).body, expected);
  // Text without markers is stored exactly as sent.
  const plain = await draft("  Plain text.\n\n");
  assert.equal(plain.body.document.body, "  Plain text.\n\n");
});
