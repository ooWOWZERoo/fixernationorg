// The single list of events Fixer Nation Insights understands. The browser
// tracker and the collection endpoint both read it, so a name or property that
// is not listed here is dropped, never stored.
//
// "intent" events are things a visitor did (a click, a view). "outcome" events
// are verified business results and come only from the server (a completed
// registration, an activated membership). An intent event never stands in for
// an outcome: a checkout click is not a purchase.

export type EventKind = "intent" | "outcome";
export type EventSource = "client" | "server";

export interface EventDefinition {
  kind: EventKind;
  source: EventSource;
  /** Property names that may be stored, with the type each must have. */
  props: Record<string, "string" | "number" | "boolean">;
  description: string;
}

export const EVENTS = {
  // Collected from the browser in Phase 1.
  page_view: {
    kind: "intent", source: "client", props: { content: "string", vw: "number" },
    description: "A page was shown. Counted once per navigation.",
  },
  page_engagement: {
    kind: "intent", source: "client", props: { ms: "number", content: "string" },
    description: "Time a page was visible with recent interaction, sent when the visitor leaves the page.",
  },
  scroll_depth: {
    kind: "intent", source: "client", props: { depth: "number", content: "string" },
    description: "The visitor scrolled to 25, 50, 75 or 100 percent of a page. Once per depth per page.",
  },
  cta_click: {
    kind: "intent", source: "client", props: { name: "string", content: "string" },
    description: "A designated call-to-action was clicked. Marked in the page with data-track-cta.",
  },
  outbound_click: {
    kind: "intent", source: "client", props: { host: "string", content: "string" },
    description: "A link to another website was clicked. Only the host is kept.",
  },
  file_download: {
    kind: "intent", source: "client", props: { ext: "string", file: "string", content: "string" },
    description: "A document or resource file link was clicked.",
  },
  web_vitals: {
    kind: "intent", source: "client", props: { lcp: "number", cls: "number", inp: "number", content: "string" },
    description: "Field measurements from a real page load: loading speed (LCP, ms), layout shift (CLS, thousandths) and responsiveness (INP, ms). Sent once, on the first page of a visit to the site.",
  },
  page_not_found: {
    kind: "intent", source: "client", props: {},
    description: "The visitor reached the not-found page. The attempted address is not stored.",
  },
  client_error: {
    kind: "intent", source: "client", props: { kind: "string" },
    description: "A script error happened in the browser. The message and stack are not stored.",
  },
  // Outcomes and verified intent. Written only by the server (Phase 3), in
  // src/lib/analytics/outcomes.ts, from the same code paths that create the
  // real records, so each one points at a record that exists.
  newsletter_subscribed: { kind: "outcome", source: "server", props: {}, description: "A newsletter signup completed." },
  registration_started: { kind: "intent", source: "client", props: {}, description: "The registration form was opened." },
  registration_completed: { kind: "outcome", source: "server", props: {}, description: "An account was created." },
  email_verified: { kind: "outcome", source: "server", props: {}, description: "An email address was verified." },
  checkout_started: { kind: "intent", source: "server", props: {}, description: "A Stripe checkout was created for a membership. Recorded by the server, so it means checkout really opened." },
  purchase_completed: {
    kind: "outcome", source: "server", props: { amountCents: "number", currency: "string" },
    description: "The first payment that collected money for a membership (from Stripe). Renewals are not recorded.",
  },
  membership_activated: { kind: "outcome", source: "server", props: {}, description: "A membership became active." },
  provider_application_submitted: { kind: "outcome", source: "server", props: {}, description: "A provider application was submitted." },
  ambassador_application_submitted: { kind: "outcome", source: "server", props: {}, description: "An ambassador application was submitted." },
  challenge_started: { kind: "outcome", source: "server", props: {}, description: "A member enrolled in a challenge." },
  challenge_completed: { kind: "outcome", source: "server", props: {}, description: "A member finished a challenge." },
  pathway_started: { kind: "outcome", source: "server", props: {}, description: "A member enrolled in a pathway." },
  pathway_completed: { kind: "outcome", source: "server", props: {}, description: "A member finished a pathway." },
  morning_boost_viewed: { kind: "intent", source: "client", props: { content: "string" }, description: "A Morning Boost entry was opened." },
  event_registered: { kind: "outcome", source: "server", props: {}, description: "A member registered for an event." },
  affiliate_referral_received: { kind: "outcome", source: "server", props: {}, description: "A referral from an affiliate was recorded." },
} satisfies Record<string, EventDefinition>;

export type EventName = keyof typeof EVENTS;

/** Events the browser is allowed to send to the collection endpoint. */
export const CLIENT_EVENT_NAMES: EventName[] = (Object.keys(EVENTS) as EventName[]).filter(
  (n) => EVENTS[n].source === "client" && !["registration_started", "morning_boost_viewed"].includes(n),
);

/** Events only the server may write. Everything the browser sends is checked against CLIENT_EVENT_NAMES, never this list. */
export const SERVER_EVENT_NAMES: EventName[] = (Object.keys(EVENTS) as EventName[]).filter((n) => EVENTS[n].source === "server");

export function isClientEvent(name: unknown): name is EventName {
  return typeof name === "string" && (CLIENT_EVENT_NAMES as string[]).includes(name);
}

const MAX_STRING = 80;

/**
 * Keep only the properties an event is allowed to carry, with the right type.
 * Strings are trimmed and capped; numbers must be finite. Anything else is
 * dropped silently.
 */
export function cleanProps(name: EventName, input: unknown): Record<string, string | number | boolean> {
  const allowed: Record<string, string> = EVENTS[name].props;
  const out: Record<string, string | number | boolean> = {};
  if (!input || typeof input !== "object") return out;
  for (const [key, type] of Object.entries(allowed)) {
    const v = (input as Record<string, unknown>)[key];
    if (type === "string" && typeof v === "string") {
      const s = v.trim().slice(0, MAX_STRING);
      if (s) out[key] = s;
    } else if (type === "number" && typeof v === "number" && Number.isFinite(v)) {
      out[key] = Math.round(v);
    } else if (type === "boolean" && typeof v === "boolean") {
      out[key] = v;
    }
  }
  return out;
}

/** Upper bounds that keep a broken measurement from skewing a report. Out of range values are dropped. */
const VITALS_MAX = { lcp: 60_000, inp: 60_000, cls: 10_000 } as const;

export function clampVitals(props: Record<string, string | number | boolean>): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const k of ["lcp", "cls", "inp"] as const) {
    const v = props[k];
    if (typeof v === "number" && v >= 0 && v <= VITALS_MAX[k] && (k === "cls" || v > 0)) out[k] = v;
  }
  return out;
}
