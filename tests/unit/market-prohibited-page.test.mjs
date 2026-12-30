// The Prohibited Items Policy as a document kind and as a public page (SP-M6c).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadServer, loadTs } from "./_market-load.mjs";

const read = (p) => fs.readFileSync(new URL("../../" + p, import.meta.url), "utf8");
const { DOC_KINDS, DOC_NAMES, DOC_VALUE_DEFS, DOC_VALUE_KEYS } = await loadTs("src/lib/market/doc-values-core.ts");
const SCHEMA_KINDS = read("prisma/schema.prisma").match(/enum MarketDocKind \{([^}]+)\}/)[1].trim().split(/\s+/);
const router = { useRouter: () => ({ query: {}, asPath: "/", pathname: "/", isReady: true, replace() {}, push() {} }) };
const layouts = { "@/components/layout/SiteLayout": { SiteLayout: ({ children }) => children }, "@/components/layout/AdminLayout": { AdminLayout: ({ children }) => children } };

test("every document kind in the schema has an admin name, a tab, and values that name it", () => {
  assert.deepEqual([...DOC_KINDS].sort(), [...SCHEMA_KINDS].sort());
  for (const kind of SCHEMA_KINDS) {
    assert.ok(DOC_NAMES[kind], kind);
    assert.ok(DOC_VALUE_KEYS.some((k) => DOC_VALUE_DEFS[k].usedIn.includes(kind)), kind + " is used by no value");
  }
  for (const k of DOC_VALUE_KEYS) for (const kind of DOC_VALUE_DEFS[k].usedIn) assert.ok(SCHEMA_KINDS.includes(kind), k + " " + kind);
  const page = loadServer("src/pages/admin/market/documents/index.tsx", { ...layouts, "next/router": router, "@/lib/market/admin-page": {} });
  const html = renderToStaticMarkup(React.createElement(page.default, { isSuper: true, market: { on: true, locked: false, environment: "Preview" } }));
  for (const kind of SCHEMA_KINDS) assert.match(html, new RegExp('id="doc-tab-' + kind + '"[^>]*>' + DOC_NAMES[kind] + "<"), kind);
});

test("the documents API takes every kind and no other", async () => {
  const { default: handler } = loadServer("src/pages/api/admin/market/documents/index.ts", {
    "@/lib/db": { db: { marketDocument: { findMany: async () => [] } } }, "@/lib/auth": { authOptions: {} },
    "next-auth": { getServerSession: async () => ({ user: { id: "u", email: "u@example.test", adminRole: "ADMIN" } }) },
  });
  const get = async (kind) => {
    const res = { code: 200, setHeader() {}, status(c) { this.code = c; return this; }, json() { return this; } };
    await handler({ method: "GET", query: { kind }, headers: {} }, res);
    return res.code;
  };
  for (const kind of SCHEMA_KINDS) assert.equal(await get(kind), 200, kind);
  assert.equal(await get("PROHIBITED_ITEMS_POLICY"), 400);
});

const DOC = { title: "Prohibited Items Policy", body: "No <b>fireworks</b>.\n\nSecond line.", version: 3, publishedAt: new Date("2027-01-29T15:00:00Z"), updatedAt: new Date("2027-01-29T15:00:00Z") };
const DRAFT = { ...DOC, body: "DRAFT, not counsel reviewed.\n\nNo fireworks." };

/** `docs` is what's published, by kind. */
async function visit(name, { docs = {}, on = true, env = "production", linkShown = true } = {}) {
  const asked = [];
  const mod = loadServer("src/pages/market/" + name + ".tsx", {
    ...layouts, "next/router": router, "@/lib/auth": { authOptions: {} }, "next-auth": { getServerSession: async () => null },
    "@/lib/db": { db: { marketDocument: { findFirst: async ({ where }) => { asked.push(where); return docs[where.kind] ?? null; } } } },
    "@/lib/market/flags": { isMarketEnabled: async () => on, isMarketLinkShown: async () => linkShown, marketEnv: () => ({ vercelEnv: env, prodUnlock: "1" }) },
  });
  const headers = {};
  const r = await mod.getServerSideProps({ req: { headers: {} }, res: { setHeader(k, v) { headers[k] = v; } }, query: {}, params: {} });
  return { ...r, asked, headers, html: r.props ? renderToStaticMarkup(React.createElement(mod.default, JSON.parse(JSON.stringify(r.props)))) : null };
}

for (const [name, kind, other, otherKind] of [["prohibited-items", "PROHIBITED_ITEMS", "protection", "BUYER_PROTECTION"], ["protection", "BUYER_PROTECTION", "prohibited-items", "PROHIBITED_ITEMS"]]) {
  test("/market/" + name + " is a 404 while the market is off, nothing is published, or production has only a draft", async () => {
    assert.equal((await visit(name, { docs: { [kind]: DOC }, on: false })).notFound, true, "market off");
    const none = await visit(name, { docs: { [otherKind]: DOC } });
    assert.equal(none.notFound, true, "only the other document is published");
    assert.ok(none.asked.length > 0 && none.asked.every((w) => w.status === "PUBLISHED"));
    assert.equal((await visit(name, { docs: { [kind]: DRAFT } })).notFound, true, "draft body");
    assert.equal((await visit(name, { docs: { [kind]: { ...DOC, title: DRAFT.body } } })).notFound, true, "draft title");
  });

  test("/market/" + name + " shows the published text, version and date, and only links to a page that exists", async () => {
    const both = await visit(name, { docs: { [kind]: DOC, [otherKind]: { ...DOC, title: "Other", body: "Other text." } } });
    assert.match(both.html, /<h1[^>]*>Prohibited Items Policy<\/h1>/);
    assert.match(both.html, /Version 3, published <time/);
    assert.ok(both.html.includes("No &lt;b&gt;fireworks&lt;/b&gt;.\n\nSecond line.") && !both.html.includes("Other text."));
    assert.match(both.html, /href="\/market"/);
    assert.ok(both.html.includes('href="/market/' + other + '"'));
    assert.equal(both.headers["X-Robots-Tag"], "index,follow");
    assert.equal((await visit(name, { docs: { [kind]: DOC }, linkShown: false })).headers["X-Robots-Tag"], "noindex,nofollow");
    for (const docs of [{ [kind]: DOC }, { [kind]: DOC, [otherKind]: DRAFT }]) assert.ok(!(await visit(name, { docs })).html.includes("/market/" + other));
  });

  test("/market/" + name + " shows a draft on Preview, labelled and not indexed", async () => {
    const r = await visit(name, { docs: { [kind]: DRAFT }, env: "preview" });
    assert.match(r.html, /DRAFT, not counsel reviewed<\/span>/);
    assert.equal(r.headers["X-Robots-Tag"], "noindex,nofollow");
  });
}

test("the sitemap lists the policy once a finished text is published", async () => {
  const none = { findMany: async () => [] };
  const paths = async (doc) => (await loadServer("src/lib/market/sitemap.ts", {
    "@/lib/db": { db: { marketCategory: none, marketListing: none, seller: none, marketDocument: { findFirst: async ({ where }) => (where.kind === "PROHIBITED_ITEMS" ? doc : null) } } },
    "@/lib/market/flags": { isMarketLinkShown: async () => true, marketEnv: () => ({ vercelEnv: "preview", prodUnlock: null }) },
  }).marketSitemapPaths()).map((p) => p.path);
  assert.deepEqual(await paths(DOC), ["/market", "/market/prohibited-items"]);
  assert.deepEqual(await paths(DRAFT), ["/market"]);
  assert.deepEqual(await paths(null), ["/market"]);
});

test("the page is an approved route, and the migration only adds the enum value", () => {
  assert.ok(read("scripts/audit-v62-routes.mjs").includes('"/market/prohibited-items"'));
  const sql = read("prisma/migrations/20270129_market_prohibited_doc_kind/migration.sql").split("\n").filter((l) => l && !l.startsWith("--"));
  assert.deepEqual(sql, [`ALTER TYPE "MarketDocKind" ADD VALUE IF NOT EXISTS 'PROHIBITED_ITEMS';`]);
});
