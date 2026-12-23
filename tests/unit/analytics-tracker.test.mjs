// Run: node --test tests/unit/analytics-tracker.test.mjs
// Drives the browser tracker against a fake window, document, clock and network.
import { test, mock, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

let sent, beacons, fetchFails, doc, win, nav;

function target() {
  const l = new Map();
  return {
    addEventListener(n, f) { (l.get(n) ?? l.set(n, new Set()).get(n)).add(f); },
    removeEventListener(n, f) { l.get(n)?.delete(f); },
    fire(n, ev = {}) { for (const f of [...(l.get(n) ?? [])]) f(ev); },
    count(n) { return l.get(n)?.size ?? 0; },
  };
}

function install() {
  sent = []; beacons = []; fetchFails = false;
  doc = Object.assign(target(), { visibilityState: "visible", referrer: "https://www.google.com/search?q=x", documentElement: { scrollHeight: 4000 } });
  win = Object.assign(target(), { innerWidth: 1280, innerHeight: 800, scrollY: 0 });
  nav = { sendBeacon: (url, blob) => { beacons.push({ url, blob }); return true; } };
  globalThis.window = win;
  globalThis.document = doc;
  globalThis.location = { search: "?utm_source=Newsletter&utm_medium=email&token=SECRET&ref=AB12CD", href: "https://fixernation.org/join", host: "fixernation.org", protocol: "https:" };
  Object.defineProperty(globalThis, "navigator", { value: nav, configurable: true });
  globalThis.fetch = (url, init) => {
    if (fetchFails) return Promise.reject(new Error("offline"));
    sent.push({ url, body: JSON.parse(init.body) });
    return Promise.resolve({ ok: true });
  };
}

// The tracker imports a sibling module without a file extension (the way the
// app is bundled), so teach plain Node to resolve that.
import { register } from "node:module";
register(new URL("../../scripts/analytics-checks/hooks.mjs", import.meta.url));
const { Tracker } = await import("../../src/lib/analytics/tracker.ts");
const route = (pathname, asPath = pathname, slug) => ({ pathname, asPath, slug });
const names = (req) => req.body.events.map((e) => e.name);
const link = (href) => ({ closest: (sel) => (sel === "a[href]" ? { href } : null) });
const cta = (name) => ({ closest: (sel) => (sel === "[data-track-cta]" ? { getAttribute: () => name } : null) });

beforeEach(() => { install(); mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_700_000_000_000 }); });
afterEach(() => { mock.timers.reset(); });

test("a page view is sent once, with the route template and campaign only on the first request", () => {
  const t = new Tracker();
  t.start(route("/blog/[slug]", "/blog/five-habits?x=1", "five-habits"), 30);
  assert.equal(sent.length, 0, "batched, not sent instantly");
  mock.timers.tick(4000);
  assert.equal(sent.length, 1);
  const req = sent[0];
  assert.equal(req.url, "/api/analytics/collect");
  assert.deepEqual(names(req), ["page_view"]);
  assert.equal(req.body.path, "/blog/[slug]");
  assert.equal(req.body.events[0].props.content, "five-habits");
  assert.equal(req.body.events[0].props.vw, 1280);
  assert.deepEqual(req.body.ctx.utm, { source: "Newsletter", medium: "email" });
  assert.equal(req.body.ctx.ref, "AB12CD");
  assert.equal(JSON.stringify(req).includes("SECRET"), false, "unknown query values are never sent");
  assert.equal(JSON.stringify(req).includes("x=1"), false, "the address bar query is never sent");
  t.stop();
});

test("the same page is not counted twice; a new page ends the old one with its engagement time", () => {
  const t = new Tracker();
  t.start(route("/about"), 30);
  t.pageView(route("/about", "/about#team"));
  mock.timers.tick(10_000);
  t.pageView(route("/blog/[slug]", "/blog/x", "x"));
  mock.timers.tick(4000);
  const all = sent.flatMap(names);
  assert.equal(all.filter((n) => n === "page_view").length, 2);
  const eng = sent.flatMap((r) => r.body.events).find((e) => e.name === "page_engagement");
  assert.ok(eng && eng.props.ms >= 8000 && eng.props.ms <= 11_000);
  t.stop();
});

test("private pages produce no events and no requests", () => {
  const t = new Tracker();
  t.start(route("/account/checkin"), 30);
  t.pageView(route("/network/messages/[id]", "/network/messages/abc"));
  mock.timers.tick(120_000);
  assert.equal(sent.length, 0);
  t.stop();
});

test("not-found pages report only that, never the address", () => {
  const t = new Tracker();
  t.start(route("/404", "/definitely-private-typo"), 30);
  mock.timers.tick(4000);
  assert.deepEqual(names(sent[0]), ["page_not_found"]);
  assert.equal(sent[0].body.events[0].path, "/404");
  assert.equal(JSON.stringify(sent[0]).includes("typo"), false);
  t.stop();
});

test("heartbeats go out every 30 seconds while the page is visible and the visitor is active", () => {
  const t = new Tracker();
  t.start(route("/"), 30);
  mock.timers.tick(4000); sent.length = 0;
  win.fire("pointerdown");
  mock.timers.tick(30_000);
  assert.equal(sent.filter((r) => r.body.heartbeat).length >= 1, true);
  const beats = sent.filter((r) => r.body.heartbeat);
  assert.equal(beats[0].body.events.length, 0, "a heartbeat carries no events");
  t.stop();
});

test("a hidden tab sends no heartbeats; an unattended visible tab stops after 3 minutes", () => {
  const t = new Tracker();
  t.start(route("/"), 30);
  mock.timers.tick(4000); sent.length = 0; beacons.length = 0;
  doc.visibilityState = "hidden";
  mock.timers.tick(120_000);
  assert.equal(sent.filter((r) => r.body.heartbeat).length, 0);
  doc.visibilityState = "visible";
  win.fire("pointerdown");
  sent.length = 0;
  mock.timers.tick(60_000);
  const early = sent.filter((r) => r.body.heartbeat).length;
  assert.ok(early >= 1, "active again, so check-ins resume");
  sent.length = 0;
  mock.timers.tick(10 * 60_000);
  const late = sent.filter((r) => r.body.heartbeat).length;
  assert.ok(late <= 5, `idle visitor stops checking in (got ${late})`);
  t.stop();
});

test("leaving the page uses sendBeacon so the last event is not lost", () => {
  const t = new Tracker();
  t.start(route("/about"), 30);
  win.fire("pointerdown");
  mock.timers.tick(6000);
  sent.length = 0;
  doc.visibilityState = "hidden";
  doc.fire("visibilitychange");
  assert.equal(beacons.length >= 1, true);
  assert.equal(beacons[0].url, "/api/analytics/collect");
  t.stop();
});

test("clicks: marked calls to action, outside links and downloads, and nothing else", () => {
  const t = new Tracker();
  t.start(route("/join"), 30);
  mock.timers.tick(4000); sent.length = 0;
  doc.fire("click", { target: cta("join-now") });
  doc.fire("click", { target: link("https://www.example.org/a/private/path?q=1") });
  doc.fire("click", { target: link("https://fixernation.org/files/guide.pdf") });
  doc.fire("click", { target: link("https://fixernation.org/about") });
  doc.fire("click", { target: { closest: () => null } });
  mock.timers.tick(4000);
  const evs = sent.flatMap((r) => r.body.events);
  assert.deepEqual(evs.map((e) => e.name), ["cta_click", "outbound_click", "file_download"]);
  assert.deepEqual(evs[1].props, { host: "example.org" });
  assert.equal(JSON.stringify(evs).includes("private"), false);
  assert.deepEqual(evs[2].props, { ext: "pdf", file: "guide.pdf" });
  t.stop();
});

test("scroll depth is reported once per step", () => {
  const t = new Tracker();
  t.start(route("/blog/[slug]", "/blog/x", "x"), 30);
  mock.timers.tick(4000); sent.length = 0;
  for (const y of [0, 300, 800, 1500, 2300, 3200, 3200]) { win.scrollY = y; win.fire("scroll"); }
  mock.timers.tick(4000);
  const depths = sent.flatMap((r) => r.body.events).filter((e) => e.name === "scroll_depth").map((e) => e.props.depth);
  assert.deepEqual(depths, [25, 50, 75, 100]);
  t.stop();
});

test("if the network is down the page never notices", async () => {
  fetchFails = true;
  const t = new Tracker();
  assert.doesNotThrow(() => { t.start(route("/"), 30); mock.timers.tick(60_000); t.pageView(route("/about")); mock.timers.tick(10_000); });
  t.stop();
});

test("stop removes every listener and timer, so withdrawing consent really stops it", () => {
  const t = new Tracker();
  t.start(route("/"), 30);
  t.stop();
  sent.length = 0; beacons.length = 0;
  mock.timers.tick(10 * 60_000);
  win.fire("pointerdown"); doc.fire("visibilitychange");
  assert.equal(sent.length + beacons.length, 0);
  assert.equal(win.count("scroll") + doc.count("click") + win.count("pagehide"), 0);
});

test("field web vitals are sent once, from the first page, with the right numbers", async () => {
  globalThis.PerformanceObserver = class {
    constructor(cb) { this.cb = cb; }
    observe(opts) {
      if (opts.type === "largest-contentful-paint") this.cb({ getEntries: () => [{ startTime: 1200.4 }, { startTime: 2100.2 }] });
      if (opts.type === "layout-shift") this.cb({ getEntries: () => [{ value: 0.05, hadRecentInput: false }, { value: 0.5, hadRecentInput: true }] });
      if (opts.type === "event") this.cb({ getEntries: () => [{ duration: 80 }, { duration: 210 }] });
    }
    disconnect() {}
  };
  try {
    const t = new Tracker();
    t.start(route("/about"), 30);
    win.fire("pointerdown");
    mock.timers.tick(2000);
    doc.visibilityState = "hidden";
    doc.fire("visibilitychange"); // first page ends here
    t.pageView(route("/blog/[slug]", "/blog/x", "x"));
    doc.fire("visibilitychange");
    const bodies = [...sent.map((r) => r.body)];
    for (const b of beacons) bodies.push(JSON.parse(await b.blob.text()));
    const vitals = bodies.flatMap((b) => b.events).filter((e) => e.name === "web_vitals");
    assert.equal(vitals.length, 1);
    assert.deepEqual(vitals[0].props, { lcp: 2100, inp: 210, cls: 50 });
    assert.equal(vitals[0].path, "/about");
    t.stop();
  } finally {
    delete globalThis.PerformanceObserver;
  }
});
