// The browser tracker. Rules it follows:
//  - It never throws and never blocks the page. Every network call is
//    fire-and-forget, and every failure is swallowed.
//  - It only runs after consent, and stops the moment consent is withdrawn.
//  - It sends route templates ("/blog/[slug]"), never the address bar.
//  - It never reads form fields, text on the page, or storage other than its
//    own. Clicks are recorded only for links and elements the site has marked.

import { contentSlug, normalizePath } from "./sanitize";

export interface RouteInfo {
  /** Next.js route template, e.g. "/blog/[slug]". */
  pathname: string;
  /** What the address bar shows, used only to avoid counting the same page twice. */
  asPath: string;
  slug?: string;
}

interface QueuedEvent {
  id: string;
  name: string;
  path: string;
  props?: Record<string, string | number>;
}

const FLUSH_MS = 4000;
const IDLE_STOP_MS = 180_000; // no interaction for 3 minutes: stop heartbeats
const ENGAGE_IDLE_MS = 30_000; // engagement time counts only with activity in the last 30 seconds
const DOWNLOAD_EXT = /\.(pdf|docx?|xlsx?|pptx?|zip|csv|epub|mp3|mp4)$/i;
const SCROLL_STEPS = [25, 50, 75, 100];

function uuid(): string {
  const c = typeof crypto !== "undefined" ? crypto : undefined;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  const b = new Uint8Array(16);
  c?.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function campaignFromUrl(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  try {
    const q = new URLSearchParams(location.search);
    const utm: Record<string, string> = {};
    for (const k of ["source", "medium", "campaign", "content", "term"]) {
      const v = q.get("utm_" + k);
      if (v) utm[k] = v;
    }
    if (Object.keys(utm).length) out.utm = utm;
    const ref = q.get("ref");
    if (ref) out.ref = ref;
    const promo = q.get("promo");
    if (promo) out.promo = promo;
  } catch {
    /* ignore */
  }
  return out;
}

export class Tracker {
  private running = false;
  private queue: QueuedEvent[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private engageTimer: ReturnType<typeof setInterval> | null = null;
  private lastInteraction = Date.now();
  private route: RouteInfo | null = null;
  private lastPageKey = "";
  private pageStart = 0;
  private engagedMs = 0;
  private scrolled = new Set<number>();
  private errorsThisPage = 0;
  private sentContext = false;
  private heartbeatSeconds = 30;
  // Field measurements of the first page of the visit (soft navigations are not measured).
  private vitals = { lcp: 0, cls: 0, inp: 0 };
  private vitalsSent = false;
  private observers: PerformanceObserver[] = [];
  private readonly listeners: [EventTarget, string, EventListener, AddEventListenerOptions?][] = [];

  start(route: RouteInfo, heartbeatSeconds: number): void {
    if (this.running || typeof window === "undefined") return;
    try {
      this.running = true;
      this.heartbeatSeconds = Math.max(15, heartbeatSeconds || 30);
      this.on(document, "visibilitychange", () => this.onVisibility());
      this.on(window, "pagehide", () => this.endPage(true));
      this.on(window, "scroll", () => { this.touch(); this.checkScroll(); }, { passive: true });
      for (const t of ["pointerdown", "keydown", "touchstart"]) this.on(window, t, () => this.touch(), { passive: true });
      this.on(document, "click", (e) => this.onClick(e as MouseEvent), { capture: true });
      this.on(window, "error", () => this.onError("error"));
      this.on(window, "unhandledrejection", () => this.onError("rejection"));
      this.engageTimer = setInterval(() => this.tickEngagement(), 1000);
      if (this.heartbeatSeconds > 0) {
        this.heartbeatTimer = setInterval(() => this.beat(), this.heartbeatSeconds * 1000);
      }
      this.startVitals();
      this.pageView(route);
    } catch {
      this.stop();
    }
  }

  private startVitals(): void {
    try {
      if (typeof PerformanceObserver === "undefined") return;
      const watch = (type: string, onEntries: (list: PerformanceEntryList) => void, extra: Record<string, unknown> = {}) => {
        try {
          const o = new PerformanceObserver((l) => onEntries(l.getEntries()));
          o.observe({ type, buffered: true, ...extra } as PerformanceObserverInit);
          this.observers.push(o);
        } catch {
          /* this browser does not support the measurement */
        }
      };
      watch("largest-contentful-paint", (es) => { const e = es[es.length - 1]; if (e) this.vitals.lcp = Math.round(e.startTime); });
      watch("layout-shift", (es) => {
        for (const e of es as unknown as { value: number; hadRecentInput: boolean }[]) if (!e.hadRecentInput) this.vitals.cls += e.value * 1000;
      });
      // Approximation of INP: the slowest interaction seen so far.
      watch("event", (es) => { for (const e of es) if (e.duration > this.vitals.inp) this.vitals.inp = Math.round(e.duration); }, { durationThreshold: 40 });
    } catch {
      /* ignore */
    }
  }

  stop(): void {
    this.running = false;
    for (const [t, n, f, o] of this.listeners) t.removeEventListener(n, f, o);
    this.listeners.length = 0;
    if (this.flushTimer) clearTimeout(this.flushTimer);
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.engageTimer) clearInterval(this.engageTimer);
    this.flushTimer = this.heartbeatTimer = this.engageTimer = null;
    for (const o of this.observers) { try { o.disconnect(); } catch { /* ignore */ } }
    this.observers = [];
    this.queue = [];
    this.lastPageKey = "";
    this.sentContext = false;
  }

  /** Call on every route change. Counts a page once, even if the route fires twice. */
  pageView(route: RouteInfo): void {
    if (!this.running) return;
    try {
      const key = route.asPath.split("#")[0].split("?")[0];
      if (key === this.lastPageKey) return;
      if (this.lastPageKey) this.endPage(false);
      this.lastPageKey = key;
      this.route = route;
      this.pageStart = Date.now();
      this.engagedMs = 0;
      this.scrolled.clear();
      this.errorsThisPage = 0;
      const notFound = route.pathname === "/404" || route.pathname === "/_error";
      const path = notFound ? "/404" : normalizePath(route.pathname);
      if (!path) return;
      if (notFound) {
        this.add({ id: uuid(), name: "page_not_found", path });
      } else {
        const props: Record<string, string | number> = { vw: window.innerWidth };
        this.add({ id: uuid(), name: "page_view", path, props });
      }
      this.flushSoon();
      this.checkScroll();
    } catch {
      /* never break the page */
    }
  }

  private on(target: EventTarget, name: string, fn: EventListener, opts?: AddEventListenerOptions): void {
    target.addEventListener(name, fn, opts);
    this.listeners.push([target, name, fn, opts]);
  }

  private touch(): void {
    this.lastInteraction = Date.now();
  }

  private currentPath(): string | null {
    return this.route ? normalizePath(this.route.pathname) : null;
  }

  private add(e: QueuedEvent): void {
    // Tag page-scoped events with the content slug (blog, Morning Boost and so on) so
    // reports can tell one article from another. Only approved public content qualifies.
    const slug = this.route?.slug ? contentSlug(this.route.pathname, this.route.slug) : null;
    if (slug && e.name !== "page_not_found") e.props = { ...(e.props ?? {}), content: slug };
    if (this.queue.length < 40) this.queue.push(e);
  }

  private flushSoon(): void {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flush(false);
    }, FLUSH_MS);
  }

  private flush(unloading: boolean, heartbeat = false): void {
    try {
      const path = this.currentPath();
      if (!path || (this.queue.length === 0 && !heartbeat)) return;
      const body: Record<string, unknown> = { path, events: this.queue.splice(0, 20) };
      if (heartbeat) body.heartbeat = true;
      body.vw = window.innerWidth;
      if (!this.sentContext) {
        this.sentContext = true;
        body.ctx = { referrer: document.referrer || undefined, ...campaignFromUrl() };
      }
      const json = JSON.stringify(body);
      if (unloading && typeof navigator.sendBeacon === "function") {
        navigator.sendBeacon("/api/analytics/collect", new Blob([json], { type: "application/json" }));
      } else {
        void fetch("/api/analytics/collect", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: json,
          keepalive: true,
          credentials: "same-origin",
        }).catch(() => undefined);
      }
    } catch {
      /* ignore */
    }
  }

  private beat(): void {
    if (!this.running || document.visibilityState !== "visible") return;
    if (Date.now() - this.lastInteraction > IDLE_STOP_MS) return;
    this.flush(false, true);
  }

  private tickEngagement(): void {
    if (document.visibilityState !== "visible") return;
    if (Date.now() - this.lastInteraction <= ENGAGE_IDLE_MS) this.engagedMs += 1000;
  }

  private endPage(unloading: boolean): void {
    try {
      if (!this.vitalsSent && this.route && (this.vitals.lcp > 0 || this.vitals.inp > 0 || this.vitals.cls > 0)) {
        const path = normalizePath(this.route.pathname);
        const props: Record<string, number> = {};
        if (this.vitals.lcp > 0) props.lcp = this.vitals.lcp;
        if (this.vitals.inp > 0) props.inp = this.vitals.inp;
        props.cls = Math.round(this.vitals.cls);
        if (path) this.add({ id: uuid(), name: "web_vitals", path, props });
        this.vitalsSent = true;
      }
      if (this.route && this.engagedMs > 0) {
        const path = normalizePath(this.route.pathname);
        if (path) this.add({ id: uuid(), name: "page_engagement", path, props: { ms: this.engagedMs } });
        this.engagedMs = 0;
      }
      this.flush(unloading);
    } catch {
      /* ignore */
    }
  }

  private onVisibility(): void {
    if (document.visibilityState === "hidden") this.endPage(true);
    else {
      this.touch();
      this.beat();
    }
  }

  private checkScroll(): void {
    try {
      const el = document.documentElement;
      if (el.scrollHeight <= window.innerHeight * 1.2) return;
      const pct = Math.round(((window.scrollY + window.innerHeight) / el.scrollHeight) * 100);
      const path = this.currentPath();
      if (!path) return;
      for (const step of SCROLL_STEPS) {
        if (pct >= step && !this.scrolled.has(step)) {
          this.scrolled.add(step);
          this.add({ id: uuid(), name: "scroll_depth", path, props: { depth: step } });
          this.flushSoon();
        }
      }
    } catch {
      /* ignore */
    }
  }

  private onClick(e: MouseEvent): void {
    try {
      const path = this.currentPath();
      const target = e.target as Element | null;
      if (!path || !target || !target.closest) return;
      const cta = target.closest("[data-track-cta]");
      if (cta) {
        const name = cta.getAttribute("data-track-cta");
        if (name) this.add({ id: uuid(), name: "cta_click", path, props: { name } });
      }
      const a = target.closest("a[href]") as HTMLAnchorElement | null;
      if (a) {
        const url = new URL(a.href, location.href);
        if (url.protocol === "http:" || url.protocol === "https:") {
          if (url.host !== location.host) {
            this.add({ id: uuid(), name: "outbound_click", path, props: { host: url.hostname.replace(/^www\./, "") } });
          } else if (DOWNLOAD_EXT.test(url.pathname)) {
            const file = url.pathname.split("/").pop() ?? "";
            this.add({ id: uuid(), name: "file_download", path, props: { ext: (file.split(".").pop() ?? "").toLowerCase(), file } });
          }
        }
      }
      if (this.queue.length) this.flushSoon();
    } catch {
      /* ignore */
    }
  }

  private onError(kind: string): void {
    try {
      const path = this.currentPath();
      if (!path || this.errorsThisPage >= 3) return;
      this.errorsThisPage += 1;
      this.add({ id: uuid(), name: "client_error", path, props: { kind } });
      this.flushSoon();
    } catch {
      /* ignore */
    }
  }
}
