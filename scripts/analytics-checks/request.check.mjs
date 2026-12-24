// Checks the rules in src/lib/analytics/request.ts with real signed session tokens. No database needed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const WT = fileURLToPath(new URL("../../", import.meta.url)).replace(/\/$/, "");
const require = createRequire(WT + "/package.json");
process.env.AUTH_SECRET = "scratch-secret-scratch-secret-scratch-secret";
const { encode } = require("next-auth/jwt");
const { parseRequest } = await import(WT + "/src/lib/analytics/request.ts");
const { parseConfig } = await import(WT + "/src/lib/analytics/config.ts");

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
const cfg = (o = {}) => parseConfig({ enabled: true, ...o });
const uuid = (n) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const now = new Date("2027-01-05T15:00:00Z");
let ip = 0;
const req = (body, o = {}) => ({
  method: "POST",
  headers: { host: "fixernation.org", origin: "https://fixernation.org", "user-agent": UA, cookie: "fn_consent=a1", "x-forwarded-for": `10.0.${++ip}.1`,
    "x-vercel-ip-country": "US", "x-vercel-ip-country-region": "NY", "accept-language": "en-US,en;q=0.9", ...(o.headers ?? {}) },
  body, socket: {},
  get cookies() { return Object.fromEntries(String(this.headers.cookie || "").split(";").filter(Boolean).map((c) => { const i = c.indexOf("="); return [c.slice(0, i).trim(), c.slice(i + 1).trim()]; })); },
});
const pv = (path = "/blog/[slug]", extra = {}) => ({ id: uuid(++ip + 1000), name: "page_view", path, props: { vw: 1280, content: "Five-Habits", ...extra } });
const tokenCookie = async (claims) => "fn_consent=a1; next-auth.session-token=" + await encode({ token: claims, secret: process.env.AUTH_SECRET });

test("collection off, no consent, GPC, wrong origin, bots", async () => {
  const body = { path: "/", events: [pv("/")] };
  assert.equal((await parseRequest(req(body), cfg({ enabled: false }), now)).skip, "disabled");
  assert.equal((await parseRequest(req(body, { headers: { cookie: "" } }), cfg(), now)).skip, "consent");
  assert.equal((await parseRequest(req(body, { headers: { cookie: "fn_consent=a0" } }), cfg(), now)).skip, "consent");
  assert.equal((await parseRequest(req(body, { headers: { "sec-gpc": "1" } }), cfg(), now)).skip, "gpc");
  assert.equal((await parseRequest(req(body, { headers: { origin: "https://evil.example" } }), cfg(), now)).skip, "origin");
  assert.equal((await parseRequest(req(body, { headers: { "user-agent": "Googlebot/2.1" } }), cfg(), now)).skip, "bot");
  assert.equal((await parseRequest(req(body, { headers: { "user-agent": "Googlebot/2.1" } }), cfg({ botFiltering: false }), now)).skip, null);
});

test("a normal guest page view is accepted and cleaned", async () => {
  const p = await parseRequest(req({ path: "/blog/[slug]", events: [pv()], ctx: { referrer: "https://www.google.com/search?q=private+worry", utm: {} } }), cfg(), now);
  assert.equal(p.skip, null);
  const i = p.input;
  assert.equal(i.ctx.authState, "guest");
  assert.equal(i.ctx.userId, null);
  assert.equal(i.ctx.referrerHost, "google.com");
  assert.equal(i.ctx.channel, "organic_search");
  assert.equal(i.ctx.region, "NY");
  assert.equal(i.ctx.deviceCategory, "desktop");
  assert.equal(i.ctx.screenSize, "large");
  assert.deepEqual(i.events[0].props, { vw: 1280, content: "five-habits" });
  assert.equal(JSON.stringify(i).includes("private"), false, "the search words never reach storage");
});

test("private pages and unknown events are dropped; outcome events cannot be sent from a browser", async () => {
  const bad = [
    { id: uuid(1), name: "page_view", path: "/account/checkin" },
    { id: uuid(2), name: "page_view", path: "/admin/users" },
    { id: uuid(3), name: "purchase_completed", path: "/join" },
    { id: uuid(4), name: "page_view", path: "/network/messages/abc" },
    { id: "not-a-uuid", name: "page_view", path: "/" },
  ];
  assert.equal((await parseRequest(req({ path: "/", events: bad }), cfg(), now)).skip, "empty");
});

test("issue topic slugs are never kept", async () => {
  const p = await parseRequest(req({ path: "/issues/[slug]", events: [pv("/issues/[slug]", { content: "grief" })] }), cfg(), now);
  assert.equal(p.input.events[0].props.content, undefined);
});

test("not-found pages never report the address that was tried", async () => {
  const p = await parseRequest(req({ path: "/404", events: [{ id: uuid(9), name: "page_not_found", path: "/secret-thing-someone-typed" }] }), cfg(), now);
  assert.equal(p.input.events[0].path, "/404");
});

test("campaign and affiliate code come through only from the first request context", async () => {
  const p = await parseRequest(req({ path: "/join", events: [pv("/join")], ctx: { referrer: "https://fixernation.org/", utm: { source: "Newsletter", medium: "email", campaign: "jan" }, ref: "AB12CD" } }), cfg(), now);
  assert.equal(p.input.ctx.referrerHost, null, "own site is not a referrer");
  assert.equal(p.input.ctx.campaign.refCode, "AB12CD");
  assert.equal(p.input.ctx.channel, "affiliate");
});

test("signed-in members, non-members, staff and test accounts", async () => {
  const body = { path: "/dashboard", heartbeat: true };
  const member = await parseRequest(req(body, { headers: { cookie: await tokenCookie({ sub: "u1", email: "jane@example.com", role: "MEMBER", adminRole: "NONE" }) } }), cfg(), now);
  assert.equal(member.input.ctx.authState, "member");
  assert.equal(member.input.ctx.userId, "u1");
  const consumer = await parseRequest(req(body, { headers: { cookie: await tokenCookie({ sub: "u2", email: "sam@example.com", role: "CONSUMER", adminRole: "NONE" }) } }), cfg(), now);
  assert.equal(consumer.input.ctx.authState, "signed_in");
  const staff = await parseRequest(req(body, { headers: { cookie: await tokenCookie({ sub: "u3", email: "boss@example.com", role: "MEMBER", adminRole: "ADMIN" }) } }), cfg(), now);
  assert.equal(staff.skip, "staff");
  const staffCounted = await parseRequest(req(body, { headers: { cookie: await tokenCookie({ sub: "u3", email: "boss@example.com", role: "MEMBER", adminRole: "ADMIN" }) } }), cfg({ excludeStaff: false }), now);
  assert.equal(staffCounted.skip, null);
  const qa = await parseRequest(req(body, { headers: { cookie: await tokenCookie({ sub: "u4", email: "qa-member@fixernation.org", role: "MEMBER", adminRole: "NONE" }) } }), cfg(), now);
  assert.equal(qa.skip, "test_account");
});

test("a heartbeat on a private page is ignored", async () => {
  assert.equal((await parseRequest(req({ path: "/account/reflections", heartbeat: true }), cfg(), now)).skip, "empty");
});

test("oversized batches are cut to 20 events", async () => {
  const events = Array.from({ length: 50 }, (_, k) => ({ id: uuid(5000 + k), name: "scroll_depth", path: "/about", props: { depth: 25 } }));
  const p = await parseRequest(req({ path: "/about", events }), cfg(), now);
  assert.equal(p.input.events.length, 20);
});

// ── IP address, city and the internal-address exclusion list ────────────────
test("no IP address or city is kept unless Record IP address and city is on", async () => {
  const body = { path: "/", events: [pv("/")] };
  const off = await parseRequest(req(body, { headers: { "x-forwarded-for": "203.0.113.5, 10.0.0.1", "x-vercel-ip-city": "New%20York" } }), cfg(), now);
  assert.equal(off.skip, null);
  assert.equal(off.input.ctx.ip, null);
  assert.equal(off.input.ctx.city, null);
  const on = await parseRequest(req(body, { headers: { "x-forwarded-for": "203.0.113.5, 10.0.0.1", "x-vercel-ip-city": "New%20York" } }), cfg({ collectIpAddress: true }), now);
  assert.equal(on.input.ctx.ip, "203.0.113.5");
  assert.equal(on.input.ctx.city, "New York");
});

test("an address that is not an IP address is never stored", async () => {
  const body = { path: "/", events: [pv("/")] };
  const p = await parseRequest(req(body, { headers: { "x-forwarded-for": "not-an-address" } }), cfg({ collectIpAddress: true }), now);
  assert.equal(p.skip, null);
  assert.equal(p.input.ctx.ip, null);
});

test("a visit from an excluded address is skipped, with recording on or off", async () => {
  const body = { path: "/", events: [pv("/")] };
  const h = { headers: { "x-forwarded-for": "203.0.113.10" } };
  assert.equal((await parseRequest(req(body, h), cfg({ excludedIpAddresses: "203.0.113.10, 198.51.100.1" }), now)).skip, "internal_ip");
  assert.equal((await parseRequest(req(body, h), cfg({ collectIpAddress: true, excludedIpAddresses: "203.0.113.10" }), now)).skip, "internal_ip");
  assert.equal((await parseRequest(req(body, h), cfg({ excludedIpAddresses: "203.0.113.11" }), now)).skip, null);
});

test("opting out still wins over everything IP related", async () => {
  const body = { path: "/", events: [pv("/")] };
  assert.equal((await parseRequest(req(body, { headers: { cookie: "fn_consent=a0" } }), cfg({ collectIpAddress: true }), now)).skip, "consent");
  assert.equal((await parseRequest(req(body, { headers: { "sec-gpc": "1" } }), cfg({ collectIpAddress: true }), now)).skip, "gpc");
});
