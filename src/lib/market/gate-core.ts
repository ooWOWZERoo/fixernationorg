// The pilot launch gate: what the system checks for each of the six items, and what still needs
// a person (BUILD_SPEC_M5, SP-M5h). Pure: no database. launch-gate.ts collects the facts.
import { END_TO_END_DRILLS, ROLLBACK_DRILL, drillStanding, type DrillFact, type DrillId, type DrillStanding } from "./drills-core";
import type { PolicyKey } from "./policy-core";

export const GATE_ITEMS = [1, 2, 3, 4, 5, 6] as const;
export type GateItem = (typeof GATE_ITEMS)[number];

export const GATE_TEXT: Record<GateItem, { title: string; confirms: string }> = {
  1: { title: "Full runs for goods and a booking, with a refund and a cancellation", confirms: "The drills were really run, and the money was right." },
  2: { title: "The ledger matched Stripe for the whole test period", confirms: "You looked at the check history and nothing in it worries you." },
  3: { title: "Live Stripe Connect and Stripe Tax are on", confirms: "Tax registrations were reviewed for every state we ship to." },
  4: { title: "Seller agreement and buyer terms are published and accepted", confirms: "The wording is final." },
  5: { title: "We can roll back", confirms: "The rollback target is the right deployment." },
  6: { title: "Every pilot seller can be paid", confirms: "The list of pilot sellers is right." },
};

// ---- Sign-offs ----

export interface SignoffFact {
  seq: number;
  item: number;
  environment: string;
  status: "SIGNED" | "WITHDRAWN";
}

/** The row that counts for each item on one site: the latest. Rows from any other site are ignored. */
export function latestSignoffs<T extends SignoffFact>(rows: readonly T[], environment: string): Map<number, T> {
  const latest = new Map<number, T>();
  for (const r of rows) {
    if (r.environment !== environment) continue;
    const seen = latest.get(r.item);
    if (!seen || r.seq > seen.seq) latest.set(r.item, r);
  }
  return latest;
}

/** Items with no sign-off on this site, or whose latest one was withdrawn. */
export function unsignedItems(rows: readonly SignoffFact[], environment: string): GateItem[] {
  const latest = latestSignoffs(rows, environment);
  return GATE_ITEMS.filter((i) => latest.get(i)?.status !== "SIGNED");
}

// ---- Clean ledger checks ----

export interface RunFact {
  seq: number;
  /** When it started reading. */
  ranAt: Date;
  day: string | null;
  failed: boolean;
  incomplete: boolean;
  stripeSimulated: boolean;
  varianceCount: number;
  unbalancedCount: number;
  unconfirmedCount: number;
  testProblemCount: number;
}

/** Why a run isn't clean, or null when it is. A check that didn't finish is never taken for zero differences. */
export function runProblem(r: RunFact): string | null {
  if (r.failed) return "the check failed";
  if (r.incomplete) return "the check couldn't cover everything";
  if (r.stripeSimulated) return "it was compared with simulated Stripe, which doesn't count";
  const n = r.varianceCount + r.unbalancedCount + r.unconfirmedCount + r.testProblemCount;
  return n > 0 ? n + (n === 1 ? " problem" : " problems") : null;
}

/**
 * The run that counts for each day: the one that started last. A slow one that started earlier read
 * older data, even when it was saved later. A longer range isn't any day's run. The launch gate and
 * the nightly job both ask here, so they can't disagree about a day.
 */
export function latestByDay<T extends Pick<RunFact, "seq" | "ranAt" | "day">>(runs: readonly T[]): Map<string, T> {
  const latest = new Map<string, T>();
  for (const r of runs) {
    if (r.day === null) continue;
    const seen = latest.get(r.day);
    const later = seen ? r.ranAt.getTime() - seen.ranAt.getTime() || r.seq - seen.seq : 1;
    if (later > 0) latest.set(r.day, r);
  }
  return latest;
}

const DAY_MS = 86_400_000;
export const dayBefore = (day: string): string => new Date(Date.parse(day) - DAY_MS).toISOString().slice(0, 10);

export interface Streak {
  days: number;
  from: string | null;
  to: string | null;
  /** The day the streak stops at, and why. */
  stop: { day: string; why: string };
}

/** Clean days in a row, counted back from yesterday (UTC). Yesterday may still be waiting for tonight's run. Every other gap stops it. */
export function cleanStreak(runs: readonly RunFact[], yesterday: string): Streak {
  const latest = latestByDay(runs);
  let day = latest.has(yesterday) ? yesterday : dayBefore(yesterday);
  const to = day;
  let days = 0;
  for (;;) {
    const run = latest.get(day);
    const why = run ? runProblem(run) : "no check was run";
    if (why) return { days, from: days > 0 ? new Date(Date.parse(day) + DAY_MS).toISOString().slice(0, 10) : null, to: days > 0 ? to : null, stop: { day, why } };
    days += 1;
    day = dayBefore(day);
  }
}

// ---- Policy values the launch needs ----

export interface FeatureFacts {
  /** Policy keys with a usable value. */
  set: ReadonlySet<string>;
  autoCancelOn: boolean;
  termsReserve: boolean;
  termsNewSellerWait: boolean;
  categoryNeedsCredential: boolean;
}

export interface FeatureNeed {
  feature: string;
  enabled: boolean;
  missing: PolicyKey[];
}

/**
 * The features that will be on when the market opens, and the values each one still needs.
 * Disputes and buyer protection come with every sale. The rest count as on once something asks for
 * them: one of their own values is set, the commercial terms name them, or a category needs them.
 */
export function policyNeeds(f: FeatureFacts): FeatureNeed[] {
  const need = (feature: string, keys: PolicyKey[], enabled = keys.some((k) => f.set.has(k))): FeatureNeed => ({ feature, enabled, missing: enabled ? keys.filter((k) => !f.set.has(k)) : [] });
  return [
    need("Bank disputes", ["disputes.lossBearer", "disputes.reversalTiming", "disputes.sellerEvidenceHours", "disputes.submitBufferHours"], true),
    need("Buyer protection", ["protection.windowDays", "protection.claimCap", "protection.shortfallPayer", "cases.sellerResponseHours"], true),
    need("Clean days before launch", ["launch.reconcileDays"], true),
    need("Return requests", ["returns.windowDays", "returns.shippingPayer", "returns.restockingFeeBps"]),
    need("Seller reserves", ["reserves.newSellerBps", "reserves.releaseDays"], f.termsReserve || f.set.has("reserves.newSellerBps") || f.set.has("reserves.releaseDays")),
    need("New-seller payout wait", ["holds.newSellerDays"], f.termsNewSellerWait || f.set.has("holds.newSellerDays")),
    need("Reviews", ["reviews.windowDays", "reviews.premoderate", "reviews.editWindowDays"], (["reviews.windowDays", "reviews.premoderate", "reviews.editWindowDays", "reviews.sellerReply"] as const).some((k) => f.set.has(k))),
    need("Listing reports", ["reports.priorityThreshold"]),
    need("Credential badges", ["badges.types", "badges.expiryRule"], f.categoryNeedsCredential || f.set.has("badges.types") || f.set.has("badges.expiryRule")),
    need("Seller scorecards", ["scorecard.metrics", "scorecard.minOrders", "scorecard.defectTargetBps"]),
    need("Canceling overdue orders", ["sla.autoCancel", "sla.cancelGraceHours"], f.autoCancelOn),
    need("INFORM warning", ["inform.salesCount", "inform.grossCents"]),
  ];
}

// ---- Evidence ----

/** "typed" is something this site can't see for itself, so the person signing says where the proof is. */
export type CheckState = "met" | "not_met" | "typed";
export interface GateCheck {
  state: CheckState;
  text: string;
}
export interface ItemEvidence {
  item: GateItem;
  state: "met" | "not_met";
  checks: GateCheck[];
  needsReference: boolean;
  needsTarget: boolean;
}

export interface PilotSeller {
  id: string;
  displayName: string;
  acceptedLatest: boolean;
  detailsSubmitted: boolean;
  transfersActive: boolean;
  requirementsDue: number;
  simulated: boolean;
  hasAccount: boolean;
  syncedAt: Date | null;
}

export interface GateFacts {
  now: Date;
  production: boolean;
  drills: readonly DrillFact[];
  /** Null while the policy value isn't set. */
  reconcileDays: number | null;
  streak: Streak;
  /** Real refunds, lost disputes and bookings inside the clean streak. */
  streakHas: { refund: boolean; lostDispute: boolean; booking: boolean };
  keyMode: string;
  probes: { connect: string; tax: string } | null;
  documents: { sellerAgreement: { version: number; usable: boolean } | null; buyerTerms: { version: number; usable: boolean } | null };
  orders: { total: number; withoutAcceptance: number };
  features: FeatureNeed[];
  sellers: readonly PilotSeller[];
}

const met = (text: string): GateCheck => ({ state: "met", text });
const not = (text: string): GateCheck => ({ state: "not_met", text });
const check = (ok: boolean, yes: string, no: string): GateCheck => (ok ? met(yes) : not(no));
const names = (list: readonly PilotSeller[]) => list.map((s) => s.displayName).join(", ");

const STANDING_TEXT: Record<DrillStanding, string> = {
  passed: "passed with real Stripe",
  failed: "failed the last time",
  only_simulated: "only passed on simulated Stripe, which doesn't count",
  not_run: "hasn't been run",
};
const drillCheck = (f: GateFacts, d: DrillId): GateCheck => {
  const s = drillStanding(f.drills, d);
  return check(s === "passed", d + " " + STANDING_TEXT[s] + ".", d + " " + STANDING_TEXT[s] + ".");
};

/** Production counts its own live runs. For a drill with no real run there, the person signing says where the Preview result is. */
const drillOrProof = (f: GateFacts, d: DrillId): GateCheck => {
  const s = drillStanding(f.drills, d);
  if (f.production && s !== "passed" && s !== "failed") return { state: "typed", text: d + " hasn't passed on this site. Run it here in live mode, or say where the Preview result is when you sign." };
  return drillCheck(f, d);
};

function endToEnd(f: GateFacts): GateCheck[] {
  return END_TO_END_DRILLS.map((d) => drillOrProof(f, d));
}

function ledgerMatches(f: GateFacts): GateCheck[] {
  if (f.production) return [{ state: "typed", text: "The test period runs on the Preview site. Say where its check history is when you sign." }];
  if (f.reconcileDays === null) return [not("The number of clean days isn't set on the Policy page.")];
  const { days, stop } = f.streak;
  const count = days + (days === 1 ? " clean day" : " clean days") + " in a row, out of " + f.reconcileDays + " needed.";
  return [
    check(days >= f.reconcileDays, count, count + " It stops at " + stop.day + ": " + stop.why + "."),
    check(f.streakHas.refund, "There's a refund in those days.", "There's no refund in those days."),
    check(f.streakHas.lostDispute, "There's a lost dispute in those days.", "There's no lost dispute in those days."),
    check(f.streakHas.booking, "There's a booking in those days.", "There's no booking in those days."),
  ];
}

const PROBE_TEXT: Record<string, string> = { enabled: "is on", not_enabled: "isn't on", unknown: "couldn't be checked", unchecked: "hasn't been checked" };

function stripeLive(f: GateFacts): GateCheck[] {
  if (!f.production) return [not("This only counts on the production site.")];
  const probe = (name: string, state: string) => check(state === "enabled", name + " is on.", name + " " + (PROBE_TEXT[state] ?? PROBE_TEXT.unknown) + ".");
  return [
    check(f.keyMode === "live", "The Stripe key is a live key.", "The Stripe key isn't a live key."),
    probe("Stripe Connect", f.probes?.connect ?? "unchecked"),
    probe("Stripe Tax", f.probes?.tax ?? "unchecked"),
  ];
}

function agreements(f: GateFacts): GateCheck[] {
  const { sellerAgreement: seller, buyerTerms: buyer } = f.documents;
  const unsigned = f.sellers.filter((s) => !s.acceptedLatest);
  const off = f.features.filter((x) => !x.enabled).map((x) => x.feature);
  const missing = f.features.filter((x) => x.missing.length > 0);
  return [
    seller === null
      ? not("No seller agreement is published.")
      : check(seller.usable, "Seller agreement version " + seller.version + " is published.", "Seller agreement version " + seller.version + " is still marked as a draft. Publish the final text and have the sellers sign that."),
    buyer === null
      ? not("No buyer terms are published.")
      : check(buyer.usable, "Buyer terms version " + buyer.version + " are published.", "Buyer terms version " + buyer.version + " are still marked as a draft, so checkout won't use them here."),
    f.sellers.length === 0
      ? not("There are no pilot sellers yet.")
      : check(seller !== null && unsigned.length === 0, "Every pilot seller signed the latest agreement.", "Still to sign the latest agreement: " + names(unsigned.length > 0 ? unsigned : f.sellers) + "."),
    check(
      f.orders.withoutAcceptance === 0,
      f.orders.total === 0 ? "There are no orders yet. Checkout can't make one without saving that the buyer agreed." : "Every order has the buyer's agreement saved with it.",
      f.orders.withoutAcceptance + (f.orders.withoutAcceptance === 1 ? " order doesn't" : " orders don't") + " have the buyer's agreement saved.",
    ),
    ...missing.map((x) => not(x.feature + " still needs a value on the Policy page: " + x.missing.join(", ") + ".")),
    ...(missing.length === 0 ? [met("Every policy value the open features need is set." + (off.length > 0 ? " Off for now: " + off.join(", ") + "." : ""))] : []),
  ];
}

function rollback(f: GateFacts): GateCheck[] {
  return [drillOrProof(f, ROLLBACK_DRILL), { state: "typed", text: "Fill in the deployment we'd go back to when you sign." }];
}

/** How old what we know from Stripe may be. */
export const CONNECT_FRESH_MS = 86_400_000;

/** What still stops a pilot seller from being paid, or null. */
export function connectGap(s: PilotSeller, now: Date): string | null {
  if (!s.hasAccount) return "hasn't started Stripe setup";
  if (s.simulated) return "has a simulated Stripe account";
  if (!s.detailsSubmitted) return "hasn't sent Stripe their details";
  if (!s.transfersActive) return "can't receive payouts yet";
  if (s.requirementsDue > 0) return "still owes Stripe " + s.requirementsDue + (s.requirementsDue === 1 ? " item" : " items");
  if (!s.syncedAt || now.getTime() - s.syncedAt.getTime() > CONNECT_FRESH_MS) return "wasn't refreshed from Stripe in the last 24 hours";
  return null;
}

function sellersReady(f: GateFacts): GateCheck[] {
  if (f.sellers.length === 0) return [not("There are no pilot sellers yet. Active sellers that aren't marked as test sellers count.")];
  return f.sellers.map((s) => {
    const gap = connectGap(s, f.now);
    return check(gap === null, s.displayName + " can be paid.", s.displayName + " " + gap + ".");
  });
}

const BUILDERS: Record<GateItem, (f: GateFacts) => GateCheck[]> = { 1: endToEnd, 2: ledgerMatches, 3: stripeLive, 4: agreements, 5: rollback, 6: sellersReady };

export function gateEvidence(f: GateFacts): ItemEvidence[] {
  return GATE_ITEMS.map((item) => {
    const checks = BUILDERS[item](f);
    const typed = checks.filter((c) => c.state === "typed").length;
    return {
      item, checks,
      state: checks.some((c) => c.state === "not_met") ? "not_met" : "met",
      needsReference: typed > (item === 5 ? 1 : 0),
      needsTarget: item === 5,
    };
  });
}

export const MIN_EVIDENCE = 10;
export const MIN_REFERENCE = 5;

/** Why this sign-off can't be saved, or null. */
export function signProblem(e: ItemEvidence, input: { evidence: string; reference: string | null; rollbackTarget: string | null }): string | null {
  if (e.state !== "met") return "This item can't be signed yet: " + e.checks.filter((c) => c.state === "not_met").map((c) => c.text).join(" ");
  if (input.evidence.trim().length < MIN_EVIDENCE) return "Say what you checked, in at least " + MIN_EVIDENCE + " characters.";
  if (e.needsReference && (input.reference?.trim().length ?? 0) < MIN_REFERENCE) return "Say where the proof from the Preview site is.";
  if (e.needsTarget && (input.rollbackTarget?.trim().length ?? 0) < MIN_REFERENCE) return "Fill in the deployment we'd go back to.";
  return null;
}
