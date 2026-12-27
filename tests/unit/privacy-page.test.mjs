// What /privacy says about Fixer Market, against what the code does. And the three legal drafts it goes with.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadServer } from "./_market-load.mjs";

const read = (path) => fs.readFileSync(new URL("../../" + path, import.meta.url), "utf8");
const page = () => {
  const mod = loadServer("src/pages/privacy.tsx", { "@/components/layout/SiteLayout": { SiteLayout: ({ children }) => children } });
  return renderToStaticMarkup(React.createElement(mod.default)).replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ");
};

test("the privacy page says what a Fixer Market seller sees, and only what the code shows them", () => {
  const text = page();
  const market = text.slice(text.indexOf("When you buy on Fixer Market Fixer"), text.indexOf("How we use website analytics If you allow"));
  assert.match(market, /that seller can see your name, your shipping address or the address where the work will be done, and what you ordered/);
  assert.match(market, /only to fill your order and help you with it/);
  assert.match(market, /your card details stay with Stripe/);
  assert.match(market, /We don't show them your email address/);
  // The two places a seller reads an order from pick no email, so the sentence above stays true.
  assert.doesNotMatch(read("src/lib/market/seller-orders.ts"), /email/i);
  assert.doesNotMatch(read("src/lib/market/booking-views.ts"), /email/i);
  assert.match(text, /Who we share it with .*the seller also gets the details they need/);
  assert.doesNotMatch(market, /—|escrow/i);
});

test("the deletion promise leaves out what has to be kept, and gives no number nobody decided", () => {
  const text = page();
  const kept = text.slice(text.indexOf("Data retention We keep"), text.indexOf("Your rights You"));
  assert.doesNotMatch(text, /If you delete your account, we remove your personal information within 30 days/);
  assert.match(kept, /email privacy@fixernation\.org from the address on the account/);
  assert.match(kept, /We keep orders, payments, refunds, seller payouts and tax records, with the name and address on them, for as long as tax, accounting and other laws require/);
  assert.match(kept, /cases and bank disputes/);
  assert.match(kept, /Reviews of Fixer Market items stay up under your first name and last initial/);
  assert.deepEqual(kept.match(/\d+/g), ["30"], "only the 30 days that were already promised");
  assert.doesNotMatch(text, /OWNER TO FILL|TODO/);
});

test("each legal draft still has its label, and its checklist matches the gaps in its text", () => {
  const readme = read("docs/market/LEGAL_DRAFTS_README.md");
  let total = 0;
  for (const [file, name] of [["SELLER_AGREEMENT_DRAFT.md", "Seller agreement"], ["BUYER_TERMS_DRAFT.md", "Buyer terms"], ["BUYER_PROTECTION_DRAFT.md", "Buyer protection"]]) {
    const draft = read("docs/market/" + file);
    const published = draft.slice(draft.indexOf("\nPUBLISHED TEXT STARTS HERE"), draft.indexOf("\nPUBLISHED TEXT ENDS HERE"));
    assert.match(published, /DRAFT, not counsel reviewed\./);
    const gaps = published.match(/\[OWNER TO FILL: /g).length;
    assert.equal(draft.match(/^- \[ \] /gm).length, gaps, file);
    assert.ok(readme.includes("**" + name + " (" + gaps + "):**"), file);
    assert.doesNotMatch(published, /—|escrow/i);
    total += gaps;
  }
  assert.ok(readme.includes("## Placeholders to fill (" + total + ")"));
  // Closed gaps mustn't come back: these said the platform couldn't do what it does now.
  assert.doesNotMatch(readme, /can't pay a closed shop/);
  assert.doesNotMatch(read("docs/market/SELLER_AGREEMENT_DRAFT.md") + read("docs/market/BUYER_TERMS_DRAFT.md"), /return terms in the listing's description/);
});
