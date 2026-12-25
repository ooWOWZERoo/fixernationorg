import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./_market-load.mjs";

const c = await loadTs("src/lib/market/checklist.ts");
const none = { total: 0, inReview: 0, rejected: 0, everApproved: 0 };
const base = { status: "ACTIVE", agreement: "signed", connect: "ready", accountUnusable: false, listings: none };
const codes = (over = {}) => c.sellerChecklist({ ...base, ...over }).map((s) => s.code);

test("a brand-new seller has everything to do, starting with the agreement", () => {
  const steps = c.sellerChecklist({ ...base, status: "DRAFT", agreement: "to_sign", connect: "not_started" });
  assert.deepEqual(steps.map((s) => [s.key, s.code, s.done]), [
    ["agreement", "sign", false], ["stripe", "stripe_start", false], ["listing_created", "account_draft", false], ["listing_approved", "no_listing", false],
  ]);
  assert.equal(c.nextStep(steps).key, "agreement");
});

test("each step follows its own data", () => {
  assert.deepEqual(["none_published", "new_version", "signed"].map((agreement) => codes({ agreement })[0]), ["not_published", "sign_new", "done"]);
  assert.deepEqual(["not_started", "details_needed", "in_review", "ready"].map((connect) => codes({ connect })[1]), ["stripe_start", "stripe_continue", "stripe_review", "done"]);
  assert.equal(codes({ accountUnusable: true })[1], "stripe_replace", "a simulated account isn't done once simulated mode is off");
  assert.deepEqual(["ACTIVE", "DRAFT", "SUSPENDED", "CLOSED"].map((status) => codes({ status })[2]), ["create_listing", "account_draft", "account_suspended", "account_closed"]);
  const listing = (l) => codes({ listings: { ...none, ...l } }).slice(2);
  assert.deepEqual(listing({ total: 1 }), ["done", "submit_listing"]);
  assert.deepEqual(listing({ total: 2, inReview: 1, rejected: 1 }), ["done", "listing_review"]);
  assert.deepEqual(listing({ total: 1, rejected: 1 }), ["done", "fix_listing"]);
  assert.deepEqual(listing({ total: 2, inReview: 1, everApproved: 1 }), ["done", "done"]);
});

test("all done leaves no next step", () => {
  assert.equal(c.nextStep(c.sellerChecklist({ ...base, listings: { total: 1, inReview: 0, rejected: 0, everApproved: 1 } })), null);
});

test("actions follow the account status and the person's role", () => {
  const act = (code, key, who = {}) => c.stepAction({ key, code, done: code === "done" }, { status: "ACTIVE", role: "OWNER", ...who });
  assert.deepEqual(act("sign", "agreement"), { kind: "link", path: "/account/seller/agreement", label: "Read and sign" });
  assert.equal(act("sign", "agreement", { role: "MANAGER" }).label, "Read the agreement");
  assert.equal(act("stripe_start", "stripe").kind, "stripe");
  assert.equal(act("stripe_start", "stripe", { role: "MANAGER" }), null);
  assert.equal(act("create_listing", "listing_created").path, "/account/seller/listings/new");
  assert.equal(act("create_listing", "listing_created", { role: "STAFF" }), null);
  assert.equal(act("account_draft", "listing_created", { status: "DRAFT" }), null);
  // The listing pages turn away a seller who isn't active, so don't link there.
  assert.equal(act("submit_listing", "listing_approved", { status: "DRAFT" }), null);
  for (const status of ["SUSPENDED", "CLOSED"]) assert.equal(act("sign", "agreement", { status }), null);
  assert.equal(c.roleNote({ key: "stripe", code: "stripe_start", done: false }, "OWNER"), null);
  assert.match(c.roleNote({ key: "stripe", code: "stripe_start", done: false }, "STAFF"), /owner/);
});

test("every step has words for the seller and the admin", () => {
  const seen = new Set();
  for (const status of ["DRAFT", "ACTIVE", "SUSPENDED", "CLOSED"])
    for (const agreement of ["none_published", "to_sign", "new_version", "signed"])
      for (const connect of ["not_started", "details_needed", "in_review", "ready"])
        for (const accountUnusable of [false, true])
          for (const l of [none, { ...none, total: 1 }, { ...none, total: 1, inReview: 1 }, { ...none, total: 1, rejected: 1 }, { ...none, total: 1, everApproved: 1 }])
            for (const s of c.sellerChecklist({ status, agreement, connect, accountUnusable, listings: l })) {
              seen.add(s.code);
              assert.ok(c.stepChip(s) && c.stepText(s, "seller") && c.stepText(s, "admin"), s.code);
            }
  assert.equal(seen.size, 16);
});
