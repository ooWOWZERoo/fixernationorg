import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { loadServer, loadTs } from "./_market-load.mjs";

const { Prisma } = createRequire(import.meta.url)("@prisma/client");
const rules = await loadTs("src/lib/market/invite-rules.ts");
const tokens = await loadTs("src/lib/market/invite-token.ts");
const { sellerInviteSchema, acceptInviteSchema } = await loadTs("src/lib/market/seller-input.ts");
const { isRealSeller } = await loadTs("src/lib/market/seller-rules.ts");
const { describeAudit } = await loadTs("src/lib/market/audit-text.ts");

test("tokens are random, and only their SHA-256 is kept", () => {
  const a = tokens.newInviteToken();
  assert.notEqual(a.token, tokens.newInviteToken().token);
  assert.equal(a.tokenHash, createHash("sha256").update(a.token).digest("hex"));
  assert.ok(!a.tokenHash.includes(a.token));
  assert.equal(tokens.looksLikeInviteToken(a.token), true);
  for (const bad of ["", a.token + "x", a.token.slice(1), "../" + a.token.slice(3), null, [a.token]]) assert.equal(tokens.looksLikeInviteToken(bad), false);
});

test("a pending invitation expires after exactly 14 days, and other statuses never do", () => {
  const sent = new Date("2026-12-24T12:00:00Z");
  const expiresAt = rules.inviteExpiry(sent);
  assert.equal(expiresAt.toISOString(), "2027-01-07T12:00:00.000Z");
  const at = (ms) => new Date(expiresAt.getTime() + ms);
  assert.equal(rules.inviteStatus({ status: "PENDING", expiresAt }, at(-1)), "PENDING");
  assert.equal(rules.inviteStatus({ status: "PENDING", expiresAt }, at(0)), "EXPIRED");
  for (const status of ["ACCEPTED", "REVOKED", "EXPIRED"]) assert.equal(rules.inviteStatus({ status, expiresAt }, at(9e9)), status);
});

test("what each status allows", () => {
  const all = ["PENDING", "ACCEPTED", "REVOKED", "EXPIRED"];
  const allowed = (action) => all.filter((s) => rules.canDoWithInvite(action, s));
  assert.deepEqual(allowed("accept"), ["PENDING"]);
  assert.deepEqual(allowed("resend"), ["PENDING", "EXPIRED"]);
  assert.deepEqual(allowed("revoke"), ["PENDING"]);
});

test("invitation input is checked and cleaned", () => {
  assert.deepEqual(sellerInviteSchema.parse({ email: " Jane@Example.TEST ", displayName: " Jane's Shop " }), { email: "jane@example.test", displayName: "Jane's Shop", tier: "NEW", isTest: false });
  for (const bad of [{ email: "nope" }, { displayName: "  " }, { displayName: "x".repeat(121) }, { tier: "GOLD" }, { isTest: "yes" }, { status: "ACTIVE" }]) {
    assert.equal(sellerInviteSchema.safeParse({ email: "a@b.test", displayName: "Shop", ...bad }).success, false, JSON.stringify(bad));
  }
  // The email never comes from the person accepting.
  assert.equal(acceptInviteSchema.safeParse({ token: "t", email: "other@b.test" }).success, false);
  assert.equal(acceptInviteSchema.safeParse({ token: "t", password: "secret-value" }).success, false);
  assert.equal(acceptInviteSchema.safeParse({ token: "t", name: " a " }).success, false);
});

test("only sellers that aren't tests are real", () => {
  assert.equal(isRealSeller({ isTest: false }), true);
  assert.equal(isRealSeller({ isTest: true }), false);
});

test("the history describes the test setting", () => {
  assert.equal(describeAudit("market.seller.updated", { fields: ["isTest"], isTest: true }).detail, "Marked as a test seller");
  assert.equal(describeAudit("market.seller.updated", { fields: ["isTest"], isTest: false }).detail, "No longer a test seller");
  assert.equal(describeAudit("market.seller.updated", { fields: ["bio"], isTest: true }).detail, "Changed: bio");
  assert.deepEqual(describeAudit("market.seller.created", { via: "invite", isTest: true }), { title: "Seller created from an invitation", detail: "Test seller" });
});

// ── the real invites.ts against a small fake database ──

const UNIQUE = { user: ["email"], seller: ["slug", "ownerUserId"], sellerInvitation: ["tokenHash"], verificationToken: ["token"] };
const cond = (v, c) => {
  if (c === null || typeof c !== "object" || c instanceof Date) return v === c;
  if ("equals" in c) return String(v).toLowerCase() === String(c.equals).toLowerCase();
  if ("startsWith" in c) return v.startsWith(c.startsWith);
  if ("lte" in c) return v <= c.lte;
  if ("gt" in c) return v > c.gt;
  throw new Error("unsupported filter " + JSON.stringify(c));
};
const matches = (row, where = {}) => Object.entries(where).every(([k, c]) => cond(row[k] ?? null, c));

function world(over = {}, { auditFails = false } = {}) {
  const state = { user: [], seller: [], sellerInvitation: [], verificationToken: [], auditLog: [], notification: [], marketLedgerEntry: [], ...structuredClone(over) };
  const clash = (fields) => new Prisma.PrismaClientKnownRequestError("clash", { code: "P2002", clientVersion: "x", meta: { target: fields } });
  const table = (name) => {
    const rows = () => state[name];
    const check = (row) => {
      for (const f of UNIQUE[name] ?? []) if (rows().some((r) => r !== row && r[f] === row[f])) throw clash([f]);
      if (name === "sellerInvitation" && row.status === "PENDING" && rows().some((r) => r !== row && r.status === "PENDING" && r.email === row.email)) throw clash(["email"]);
    };
    const find = async ({ where }) => structuredClone(rows().find((r) => matches(r, where)) ?? null);
    const updateMany = async ({ where, data }) => {
      const hit = rows().filter((r) => matches(r, where));
      for (const r of hit) { Object.assign(r, data); check(r); }
      return { count: hit.length };
    };
    return {
      findUnique: find, findFirst: find, findUniqueOrThrow: find,
      findMany: async ({ where }) => structuredClone(rows().filter((r) => matches(r, where))),
      create: async ({ data }) => {
        if (name === "auditLog" && auditFails) throw new Error("audit insert failed");
        const defaults = { user: { passwordHash: null }, seller: { status: "DRAFT", tier: "NEW", isTest: false }, sellerInvitation: { status: "PENDING", acceptedByUserId: null } }[name] ?? {};
        const row = { id: `${name}-${rows().length + 1}`, ...defaults, ...data };
        check(row);
        rows().push(row);
        return structuredClone(row);
      },
      updateMany,
      update: async ({ where, data }) => { await updateMany({ where, data }); return find({ where }); },
      deleteMany: async ({ where }) => { state[name] = rows().filter((r) => !matches(r, where)); return { count: 0 }; },
    };
  };
  const db = new Proxy({}, {
    get: (_t, name) => name === "$queryRaw" ? async () => [] : name !== "$transaction" ? table(name) : async (fn) => {
      const before = structuredClone(state);
      try { return await fn(db); } catch (err) { Object.assign(state, before); throw err; }
    },
  });
  const mail = [];
  const journeys = [];
  const stubs = {
    "@/lib/db": { db }, "@/lib/auth": { authOptions: {} }, "next-auth": {},
    "@/lib/email": { sendTransactionalEmail: async (m) => { mail.push(m); } },
    "@/lib/automation": { enrollInJourneys: async (j) => { journeys.push(j); } },
    "@/lib/site-origin": { siteOrigin: () => "https://site.test" },
  };
  return { state, mail, journeys, stubs, lib: loadServer("src/lib/market/invites.ts", stubs) };
}

const by = { actor: { id: "admin", email: "admin@example.test" }, ip: null };
const INPUT = { email: "new@example.test", displayName: "Jane's <b>Shop</b>", tier: "NEW", isTest: true };
const tokenOf = (r) => r.inviteUrl.split("/").pop();
const actions = (w) => w.state.auditLog.map((a) => a.action);

test("inviting someone new, then accepting, makes the account, seller and owner together", async () => {
  const w = world();
  const r = await w.lib.inviteSeller(INPUT, "admin", by);
  const token = tokenOf(r);
  assert.equal(r.kind, "invitation");
  assert.equal(w.mail[0].to, INPUT.email);
  assert.ok(w.mail[0].text.includes(r.inviteUrl));
  assert.ok(w.mail[0].html.includes("&lt;b&gt;") && !w.mail[0].html.includes("<b>"));
  assert.equal(w.state.user.length + w.state.seller.length, 0);

  assert.deepEqual(await w.lib.viewInvite(token, null), { state: "ready", email: INPUT.email, displayName: INPUT.displayName, newAccount: true });
  await assert.rejects(w.lib.acceptInvite(token, undefined, null, null), (e) => e.code === "name_needed" && e.status === 400);
  const { resetToken } = await w.lib.acceptInvite(token, "Jane Doe", null, "1.2.3.4");

  const [user] = w.state.user;
  const [seller] = w.state.seller;
  assert.deepEqual([user.email, user.name, user.passwordHash, user.role], [INPUT.email, "Jane Doe", null, undefined]);
  assert.ok(user.emailVerified instanceof Date);
  assert.deepEqual([seller.ownerUserId, seller.status, seller.isTest, seller.createdByAdminId], [user.id, "DRAFT", true, "admin"]);
  assert.deepEqual(seller.members, { create: { userId: user.id, role: "OWNER" } });
  assert.deepEqual([w.state.sellerInvitation[0].status, w.state.sellerInvitation[0].sellerId], ["ACCEPTED", seller.id]);
  assert.deepEqual(w.state.verificationToken.map((v) => [v.identifier, v.token]), [["reset:" + INPUT.email, resetToken]]);
  assert.deepEqual(actions(w), ["market.seller.invited", "market.seller.created", "market.seller.invite_accepted"]);
  assert.deepEqual(w.journeys, [{ trigger: "SIGNUP", userId: user.id }]);

  // Nothing stored gives the link away.
  assert.ok(!JSON.stringify([w.state.sellerInvitation, w.state.auditLog]).includes(token));
  assert.ok(!JSON.stringify(w.state.auditLog.map((a) => a.metadata)).includes(INPUT.email));

  // A tab closed before choosing a password isn't a dead end; after that the link is spent.
  assert.equal((await w.lib.viewInvite(token, null)).state, "finish_password");
  const again = await w.lib.acceptInvite(token, undefined, null, null);
  assert.notEqual(again.resetToken, resetToken);
  assert.deepEqual([w.state.verificationToken.length, w.state.seller.length], [1, 1]);
  w.state.user[0].passwordHash = "set";
  assert.equal((await w.lib.viewInvite(token, null)).state, "used");
  await assert.rejects(w.lib.acceptInvite(token, "Jane Doe", null, null), (e) => e.status === 409);
});

test("accepting is undone in full when its audit entry can't be saved", async () => {
  const seed = world();
  const token = tokenOf(await seed.lib.inviteSeller(INPUT, "admin", by));
  const w = world({ sellerInvitation: seed.state.sellerInvitation }, { auditFails: true });
  await assert.rejects(w.lib.acceptInvite(token, "Jane Doe", null, null), /audit insert failed/);
  assert.deepEqual([w.state.user, w.state.seller, w.state.verificationToken, w.state.sellerInvitation[0].status], [[], [], [], "PENDING"]);
  await assert.rejects(w.lib.inviteSeller({ ...INPUT, email: "b@example.test" }, "admin", by), /audit insert failed/);
  assert.equal(w.state.sellerInvitation.length, 1);
  assert.equal(w.mail.length, 0);
});

test("resending kills the old link, and revoking kills the new one", async () => {
  const w = world();
  const first = await w.lib.inviteSeller(INPUT, "admin", by);
  const second = await w.lib.resendInvite(first.invitation.id, by);
  assert.equal((await w.lib.viewInvite(tokenOf(first), null)).state, "invalid");
  assert.equal((await w.lib.viewInvite(tokenOf(second), null)).state, "ready");
  await assert.rejects(w.lib.inviteSeller(INPUT, "admin", by), (e) => e.code === "invite_open");
  await w.lib.revokeInvite(first.invitation.id, by);
  assert.equal((await w.lib.viewInvite(tokenOf(second), null)).state, "revoked");
  await assert.rejects(w.lib.acceptInvite(tokenOf(second), "Jane Doe", null, null), (e) => e.status === 410);
  await assert.rejects(w.lib.resendInvite(first.invitation.id, by), (e) => e.code === "invite_closed");
  assert.deepEqual(actions(w), ["market.seller.invited", "market.seller.invite_resent", "market.seller.invite_revoked"]);
  assert.equal((await w.lib.inviteSeller(INPUT, "admin", by)).kind, "invitation");
});

test("an expired link is refused, can be resent, and doesn't block a new invitation", async () => {
  const w = world();
  const r = await w.lib.inviteSeller(INPUT, "admin", by);
  w.state.sellerInvitation[0].expiresAt = new Date(Date.now() - 1000);
  assert.equal((await w.lib.viewInvite(tokenOf(r), null)).state, "expired");
  await assert.rejects(w.lib.acceptInvite(tokenOf(r), "Jane Doe", null, null), (e) => e.status === 410);
  await assert.rejects(w.lib.revokeInvite(r.invitation.id, by), (e) => e.code === "invite_closed");
  await w.lib.inviteSeller(INPUT, "admin", by);
  assert.deepEqual(w.state.sellerInvitation.map((i) => i.status), ["EXPIRED", "PENDING"]);
  await assert.rejects(w.lib.resendInvite(r.invitation.id, by), (e) => e.code === "invite_open");
});

test("the link only works for the invited email", async () => {
  const w = world({ user: [{ id: "other", email: "other@example.test", passwordHash: "x" }] });
  const token = tokenOf(await w.lib.inviteSeller(INPUT, "admin", by));
  const other = { id: "other", email: "other@example.test" };
  assert.equal((await w.lib.viewInvite(token, other)).state, "wrong_account");
  await assert.rejects(w.lib.acceptInvite(token, "Other", other, null), (e) => e.status === 403);

  // They sign up on their own before accepting: now they must be signed in.
  w.state.user.push({ id: "jane", email: INPUT.email, name: "Jane", passwordHash: "x" });
  assert.equal((await w.lib.viewInvite(token, null)).state, "sign_in");
  await assert.rejects(w.lib.acceptInvite(token, "Jane", null, null), (e) => e.status === 401);
  assert.deepEqual(await w.lib.acceptInvite(token, undefined, { id: "jane", email: INPUT.email }, null), { resetToken: null });
  assert.equal(w.state.seller[0].ownerUserId, "jane");
  assert.equal(w.state.user.length, 2);
  assert.equal(w.journeys.length, 0);
});

test("someone with an account is set up at once, but only for one seller", async () => {
  const w = world({ user: [{ id: "jane", email: "Jane@Example.test", name: "Jane Doe", passwordHash: "x" }], seller: [{ id: "s0", slug: "janes-shop", ownerUserId: "zed" }] });
  const input = { ...INPUT, email: "jane@example.test", displayName: "Jane's Shop" };
  const r = await w.lib.inviteSeller(input, "admin", by);
  assert.deepEqual([r.kind, r.seller.slug, r.seller.isTest, r.seller.status], ["seller", "janes-shop-2", true, "DRAFT"]);
  assert.equal(w.state.sellerInvitation.length, 0);
  assert.equal(w.mail[0].to, "Jane@Example.test");
  assert.ok(w.mail[0].text.includes("https://site.test/account/seller"));
  assert.deepEqual(w.state.notification.map((n) => [n.userId, n.link]), [["jane", "/account/seller"]]);
  assert.deepEqual(w.state.auditLog.map((a) => [a.action, a.metadata.isTest, a.metadata.via]), [["market.seller.created", true, "invite"]]);
  await assert.rejects(w.lib.inviteSeller(input, "admin", by), (e) => e.code === "owns_seller" && e.status === 409);
});

test("a mail failure keeps the invitation and says so, without logging the link", async () => {
  const w = world();
  const lib = loadServer("src/lib/market/invites.ts", { ...w.stubs, "@/lib/email": { sendTransactionalEmail: async (m) => { throw new Error(m.text); } } });
  const logged = [];
  const original = console.error;
  console.error = (...a) => logged.push(a.join(" "));
  let r;
  try { r = await lib.inviteSeller(INPUT, "admin", by); } finally { console.error = original; }
  assert.equal(r.emailSent, false);
  assert.equal(w.state.sellerInvitation.length, 1);
  assert.equal(logged.length, 1);
  assert.ok(!logged[0].includes(tokenOf(r)));
});

test("the test setting can't change once the seller has a ledger entry", async () => {
  const run = async (ledger) => {
    const w = world({ seller: [{ id: "s1", status: "ACTIVE", tier: "NEW", slug: "shop", isTest: false, suspendedReason: null }], marketLedgerEntry: ledger });
    const { default: handler } = loadServer("src/pages/api/admin/market/sellers/[id]/index.ts", { ...w.stubs, "@/lib/stripe": {}, "next-auth": { getServerSession: async () => ({ user: { id: "admin", email: "a@b.test", adminRole: "ADMIN" } }) } });
    const res = { statusCode: 200, setHeader() {}, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
    await handler({ method: "PATCH", headers: {}, query: { id: "s1" }, body: { isTest: true } }, res);
    return { status: res.statusCode, isTest: w.state.seller[0].isTest, audit: w.state.auditLog.map((a) => a.metadata) };
  };
  assert.deepEqual(await run([]), { status: 200, isTest: true, audit: [{ fields: ["isTest"], isTest: true }] });
  assert.deepEqual(await run([{ id: "l1", sellerId: "s1" }]), { status: 409, isTest: false, audit: [] });
  assert.equal((await run([{ id: "l1", sellerId: "someone-else" }])).status, 200);
});
