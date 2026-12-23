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
    kind: "intent", source: "client", props: { ms: "number" },
    description: "Time a page was visible with recent interaction, sent when the visitor leaves the page.",
  },
  scroll_depth: {
    kind: "intent", source: "client", props: { depth: "number" },
    description: "The visitor scrolled to 25, 50, 75 or 100 percent of a page. Once per depth per page.",
  },
  cta_click: {
    kind: "intent", source: "client", props: { name: "string" },
    description: "A designated call-to-action was clicked. Marked in the page with data-track-cta.",
  },
  outbound_click: {
    kind: "intent", source: "client", props: { host: "string" },
    description: "A link to another website was clicked. Only the host is kept.",
  },
  file_download: {
    kind: "intent", source: "client", props: { ext: "string", file: "string" },
    description: "A document or resource file link was clicked.",
  },
  page_not_found: {
    kind: "intent", source: "client", props: {},
    description: "The visitor reached the not-found page. The attempted address is not stored.",
  },
  client_error: {
    kind: "intent", source: "client", props: { kind: "string" },
    description: "A script error happened in the browser. The message and stack are not stored.",
  },
  // Defined now so the taxonomy is stable. Emitted by the server in later phases.
  newsletter_subscribed: { kind: "outcome", source: "server", props: {}, description: "A newsletter signup completed." },
  registration_started: { kind: "intent", source: "client", props: {}, description: "The registration form was opened." },
  registration_completed: { kind: "outcome", source: "server", props: {}, description: "An account was created." },
  email_verified: { kind: "outcome", source: "server", props: {}, description: "An email address was verified." },
  checkout_started: { kind: "intent", source: "client", props: {}, description: "Checkout was opened." },
  purchase_completed: { kind: "outcome", source: "server", props: {}, description: "A payment completed (from Stripe)." },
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
  (n) => EVENTS[n].source === "client" && !["registration_started", "checkout_started", "morning_boost_viewed"].includes(n),
);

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
