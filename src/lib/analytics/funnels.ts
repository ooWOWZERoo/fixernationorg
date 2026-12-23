// Funnel definitions and the arithmetic on them (Phase 3). Pure: nothing here
// touches the database, so every rule can be tested directly.
//
// A funnel is an ordered list of steps. For the website funnels the unit is a
// visitor (a browser), and a visitor only counts at a step if they also did
// every earlier step, in order, inside the selected dates. The first step is
// "had a visit that matches the filters". That is stated on every funnel page.
//
// Steps are one of three kinds:
//  - visit:  the visitor had a visit (the first step of every website funnel).
//  - page:   the visitor was shown one of these pages (a page_view event).
//            This is intent, never an outcome.
//  - event:  the server recorded an outcome or a verified intent event for
//            them (see outcomes.ts).
// "sourceTotal" names the real records the step can be reconciled against.

import type { EventName } from "./events";
import type { Metric } from "./reports";

export type StepMatch =
  | { kind: "visit" }
  | { kind: "page"; paths: string[] }
  | { kind: "event"; name: EventName };

/** Counts taken straight from the records, shown beside the tracked count. */
export type SourceKey =
  | "registrations"
  | "emailVerified"
  | "newsletter"
  | "newMemberships"
  | "providerApplications"
  | "ambassadorApplications"
  | "eventRsvps";

export interface FunnelStepDef {
  key: string;
  label: string;
  description: string;
  match: StepMatch;
  source?: SourceKey;
}

export interface FunnelDef {
  key: string;
  label: string;
  description: string;
  /** "visitors" funnels come from visits and events. "members" funnels come only from member records. */
  unit: "visitors" | "members";
  steps: FunnelStepDef[];
}

export const SOURCE_LABELS: Record<SourceKey, string> = {
  registrations: "Accounts created",
  emailVerified: "Emails verified",
  newsletter: "Newsletter signups",
  newMemberships: "Memberships started",
  providerApplications: "Provider applications",
  ambassadorApplications: "Ambassador applications",
  eventRsvps: "Event registrations",
};

const VISIT: FunnelStepDef = { key: "visit", label: "Visited the site", description: "Had a visit in this period that matches the filters.", match: { kind: "visit" } };

export const VISITOR_FUNNELS: FunnelDef[] = [
  {
    key: "visitor_to_member",
    label: "Visitor to member",
    description: "From a first visit to a verified account.",
    unit: "visitors",
    steps: [
      VISIT,
      { key: "register_page", label: "Opened the sign-up page", description: "Was shown the sign-up page.", match: { kind: "page", paths: ["/register"] } },
      { key: "registered", label: "Created an account", description: "An account was created from this browser.", match: { kind: "event", name: "registration_completed" }, source: "registrations" },
      { key: "verified", label: "Verified their email", description: "Confirmed the email address from the link we sent.", match: { kind: "event", name: "email_verified" }, source: "emailVerified" },
    ],
  },
  {
    key: "membership_purchase",
    label: "Membership purchase",
    description: "From the membership page to a started membership and a first payment.",
    unit: "visitors",
    steps: [
      VISIT,
      { key: "offer", label: "Viewed the membership page", description: "Was shown the membership offer page.", match: { kind: "page", paths: ["/join"] } },
      { key: "checkout", label: "Started checkout", description: "A Stripe checkout was created for them.", match: { kind: "event", name: "checkout_started" } },
      { key: "membership", label: "Membership started", description: "A membership became active or began its free trial.", match: { kind: "event", name: "membership_activated" }, source: "newMemberships" },
      { key: "paid", label: "First payment collected", description: "Stripe collected a first payment. Free trials reach this step only if the trial turns into a paid month inside the dates.", match: { kind: "event", name: "purchase_completed" } },
    ],
  },
  {
    key: "newsletter",
    label: "Newsletter signup",
    description: "How many visitors join the newsletter.",
    unit: "visitors",
    steps: [
      VISIT,
      { key: "subscribed", label: "Signed up for the newsletter", description: "A newsletter signup completed.", match: { kind: "event", name: "newsletter_subscribed" }, source: "newsletter" },
    ],
  },
  {
    key: "provider_application",
    label: "Provider application",
    description: "From the provider page to a submitted application.",
    unit: "visitors",
    steps: [
      VISIT,
      { key: "page", label: "Viewed the provider application", description: "Was shown the Become a Provider page.", match: { kind: "page", paths: ["/become-a-provider"] } },
      { key: "submitted", label: "Submitted an application", description: "A provider application was submitted.", match: { kind: "event", name: "provider_application_submitted" }, source: "providerApplications" },
    ],
  },
  {
    key: "ambassador_application",
    label: "Ambassador application",
    description: "From the ambassador page to a submitted application.",
    unit: "visitors",
    steps: [
      VISIT,
      { key: "page", label: "Viewed the ambassador application", description: "Was shown the Become an Ambassador page.", match: { kind: "page", paths: ["/become-an-ambassador"] } },
      { key: "submitted", label: "Submitted an application", description: "An ambassador application was submitted.", match: { kind: "event", name: "ambassador_application_submitted" }, source: "ambassadorApplications" },
    ],
  },
  {
    key: "event_registration",
    label: "Event registration",
    description: "From looking at events to registering for one.",
    unit: "visitors",
    steps: [
      VISIT,
      { key: "events", label: "Viewed an event", description: "Was shown the events list or an event page.", match: { kind: "page", paths: ["/events", "/events/[slug]"] } },
      { key: "registered", label: "Registered for an event", description: "A member registered for an event (waitlist places are not counted).", match: { kind: "event", name: "event_registered" }, source: "eventRsvps" },
    ],
  },
];

/** Member funnel: counted only from member records, so it needs no tracking and ignores filters. */
export const MEMBER_FUNNEL: FunnelDef = {
  key: "member_activation",
  label: "Member activation",
  description: "What accounts created in this period have done since. Counted from member records, as of today.",
  unit: "members",
  steps: [
    { key: "created", label: "Created an account", description: "Accounts created in the period. Test accounts are left out.", match: { kind: "visit" }, source: "registrations" },
    { key: "verified", label: "Verified their email", description: "Of those accounts, how many have confirmed their email.", match: { kind: "visit" } },
    { key: "membership", label: "Started a membership", description: "Of those accounts, how many started a Stripe membership, including free trials.", match: { kind: "visit" } },
    { key: "active", label: "Membership active now", description: "Of those accounts, how many have a Stripe membership that is active or in its free trial today. Gift and manually granted memberships are not counted.", match: { kind: "visit" } },
  ],
};

export const ALL_FUNNELS: FunnelDef[] = [...VISITOR_FUNNELS, MEMBER_FUNNEL];

export function funnelByKey(key: string): FunnelDef | null {
  return ALL_FUNNELS.find((f) => f.key === key) ?? null;
}

/** Event names a visitor funnel relies on, to find out since when each has been recorded. */
export function eventNamesUsed(defs: FunnelDef[]): EventName[] {
  const out = new Set<EventName>();
  for (const f of defs) for (const s of f.steps) if (s.match.kind === "event") out.add(s.match.name);
  return [...out];
}

// ── Arithmetic ──────────────────────────────────────────────────────────────

/** Fewer than this many people at the first step and the rates are noise. */
export const LOW_SAMPLE = 30;

export interface StepResult {
  key: string;
  label: string;
  description: string;
  count: Metric;
  previous: Metric | null;
  /** Share of the step before it that reached this one (0 to 1), or null. */
  rateFromPrevious: number | null;
  /** Share of the first step that reached this one (0 to 1), or null. */
  rateFromStart: number | null;
  /** People lost between the step before and this one, or null. */
  lost: number | null;
  /** Count of real records this step can be checked against, or null. */
  sourceTotal: number | null;
  sourceLabel: string | null;
  /** Events of this step recorded in the period by anyone we tracked, with or without the earlier steps. */
  trackedTotal: number | null;
  /** Why the count is not shown, in plain words. */
  note: string | null;
}

/** A count turned into a Metric: null is "not available", never 0. */
export function countMetric(n: number | null): Metric {
  if (n === null) return { value: null, state: "unavailable" };
  return { value: n, state: n === 0 ? "zero" : "ok" };
}

/** The share of `part` in `whole`, or null if the whole is missing or zero. */
export function share(part: number | null, whole: number | null): number | null {
  if (part === null || whole === null || whole <= 0) return null;
  return part / whole;
}

/**
 * A funnel can never grow as it goes down. If a later step is larger than an
 * earlier one (which the queries cannot produce, but a bad edit could), cap it
 * so a report never shows more people finishing than started.
 */
export function enforceFunnelShape(counts: (number | null)[]): (number | null)[] {
  const out: (number | null)[] = [];
  let ceiling: number | null = null;
  for (const c of counts) {
    if (c === null) { out.push(null); continue; }
    const v: number = ceiling === null ? c : Math.min(c, ceiling);
    out.push(v);
    ceiling = v;
  }
  return out;
}

export interface StepInput {
  def: FunnelStepDef;
  count: number | null;
  previous: number | null;
  sourceTotal: number | null;
  trackedTotal: number | null;
  note: string | null;
}

/** Turn raw counts into step results with rates. `hasPrevious` says whether a comparison period exists. */
export function buildSteps(inputs: StepInput[], hasPrevious: boolean): StepResult[] {
  const counts = enforceFunnelShape(inputs.map((i) => i.count));
  const prevCounts = hasPrevious ? enforceFunnelShape(inputs.map((i) => i.previous)) : null;
  const start = counts[0] ?? null;
  return inputs.map((inp, i) => {
    const c = counts[i];
    const before = i > 0 ? counts[i - 1] : null;
    return {
      key: inp.def.key,
      label: inp.def.label,
      description: inp.def.description,
      count: countMetric(c),
      previous: prevCounts ? countMetric(prevCounts[i]) : null,
      rateFromPrevious: i === 0 ? null : share(c, before),
      rateFromStart: i === 0 ? null : share(c, start),
      lost: i === 0 || c === null || before === null ? null : Math.max(before - c, 0),
      sourceTotal: inp.sourceTotal,
      sourceLabel: inp.def.source ? SOURCE_LABELS[inp.def.source] : null,
      trackedTotal: inp.trackedTotal,
      note: inp.note,
    };
  });
}

/** Overall conversion: last step over first step, or null when it cannot be said. */
export function overallRate(steps: StepResult[]): number | null {
  if (steps.length < 2) return null;
  return share(steps[steps.length - 1].count.value, steps[0].count.value);
}

export function isLowSample(steps: StepResult[]): boolean {
  const first = steps[0]?.count.value;
  return typeof first === "number" && first < LOW_SAMPLE;
}

/** "5 of 8 records are linked to a tracked visit", as a share, for the reconciliation column. */
export function linkedShare(tracked: number | null, sourceTotal: number | null): number | null {
  if (tracked === null || sourceTotal === null || sourceTotal <= 0) return null;
  return Math.min(tracked / sourceTotal, 1);
}
