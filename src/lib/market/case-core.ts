// Buyer cases: when one can be opened, what it can ask for, and who can move it where.
// Pure apart from two date helpers. Nothing here moves money: a seller's answer is a proposal.
import { addDays, type SubStatus } from "./fulfilment-core";
import { RETURN_PAYER_POLICY, type ReturnTerms } from "./return-terms";

export type CaseKind = "RETURN" | "NOT_RECEIVED" | "NOT_AS_DESCRIBED" | "SERVICE_PROBLEM";
export const CASE_KINDS: readonly CaseKind[] = ["NOT_RECEIVED", "NOT_AS_DESCRIBED", "RETURN", "SERVICE_PROBLEM"];
export type CaseStatus = "OPEN" | "SELLER_RESPONDED" | "AWAITING_RETURN" | "RETURN_IN_TRANSIT" | "RETURN_RECEIVED" | "ESCALATED" | "RESOLVED" | "WITHDRAWN";
export type CaseOutcome = "REFUND_FULL" | "REFUND_PARTIAL" | "REPLACEMENT" | "NO_REFUND";

/** The same list as the partial unique index in the migration, the other way round. */
export const FINISHED: readonly CaseStatus[] = ["RESOLVED", "WITHDRAWN"];
export const isFinished = (s: CaseStatus): boolean => FINISHED.includes(s);

export const HOUR_MS = 3_600_000;
export const STATEMENT = { min: 10, max: 4000 } as const;
export const MESSAGE_MAX = 4000;
export const CASE_LIMIT = { max: 5, windowMs: 24 * HOUR_MS } as const;
export const MESSAGE_LIMIT = { max: 30, windowMs: HOUR_MS } as const;

// ---- The policy a case is opened under ----

/** Null for a part an admin hasn't set. That part stays off. The recommended values are never used here. */
export interface CasePolicy {
  sellerResponseHours: number | null;
  returns: { windowDays: number; shippingPayer: string; restockingFeeBps: number } | null;
  protection: { windowDays: number; claimCap: string } | null;
  /** From the marketplace rules. Part of the estimated delivery date for goods. */
  autoDeliveryDays: number | null;
}

/** Copied onto the case when it's opened, so a later policy change never moves its dates or terms. */
export interface CaseSnapshot {
  version: 1;
  kind: CaseKind;
  openedAt: string;
  sellerResponseHours: number;
  opensAt: string;
  closesAt: string;
  windowDays: number;
  estimatedDeliveryAt: string | null;
  handlingDays: number | null;
  autoDeliveryDays: number | null;
  returns: { shippingPayer: string; restockingFeeBps: number } | null;
  claimCap: string | null;
}

// ---- Opening one ----

export interface LineFacts {
  type: "GOODS_PHYSICAL" | "GOODS_DIGITAL" | "SERVICE";
  partStatus: SubStatus;
  paidAt: Date | null;
  handlingDays: number | null;
  /** What the seller promised for this item when it was bought. Null means the policy's default counts. */
  returnTerms: ReturnTerms | null;
  deliveredAt: Date | null;
  /** Booking.completedAt, or endAt until it's marked complete. Null when there's no visit that went ahead. */
  serviceEndedAt: Date | null;
  /** What the buyer hasn't had back yet, before tax. */
  leftCents: number;
  chargebackOpen: boolean;
  caseOpen: boolean;
}

export interface CaseWindow {
  opensAt: Date;
  closesAt: Date;
  windowDays: number;
  estimatedDeliveryAt: Date | null;
}

export type OpenCheck = { ok: true; window: CaseWindow } | { ok: false; code: string; message: string };

const no = (code: string, message: string): OpenCheck => ({ ok: false, code, message });
/** The server doesn't know the buyer's time zone, so the date says which one it is. */
const day = (d: Date) => d.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }) + " (UTC)";

export const kindFits = (kind: CaseKind, type: LineFacts["type"]): boolean => (kind === "SERVICE_PROBLEM") === (type === "SERVICE");

/** Paid, plus the seller's handling time, plus the days after which we'd call a shipped order delivered. */
export const estimatedDelivery = (paidAt: Date, handlingDays: number | null, autoDeliveryDays: number): Date => addDays(paidAt, (handlingDays ?? 0) + autoDeliveryDays);

const OFF = "This isn't open on Fixer Market yet. Get in touch with us and we'll help you with your order.";

/** The return terms for one item: the seller's own when they had set them, or the policy's default. */
function returnsFor(f: Pick<LineFacts, "returnTerms">, p: CasePolicy): CasePolicy["returns"] {
  const t = f.returnTerms;
  if (!t) return p.returns;
  return t.accepted ? { windowDays: t.windowDays, shippingPayer: RETURN_PAYER_POLICY[t.shippingPaidBy], restockingFeeBps: t.restockingFeeBps } : null;
}

/** Both ends of the window count, to the millisecond. */
export function checkOpen(kind: CaseKind, f: LineFacts, p: CasePolicy, now: Date): OpenCheck {
  if (!kindFits(kind, f.type)) return no("wrong_kind", f.type === "SERVICE" ? "That's for items, and this is a service." : "That's for services, and this is an item.");
  if (f.paidAt === null || f.partStatus === "PENDING") return no("not_paid", "This order hasn't been paid, so there's nothing to report yet.");
  if (f.chargebackOpen) return no("chargeback_open", "You've disputed this payment with your bank, and the bank is handling it. We can't open a second case for it here.");
  if (f.partStatus === "CANCELED") return no("canceled", "The seller canceled this order. If your refund hasn't arrived, get in touch with us.");
  if (f.partStatus === "REFUNDED" || f.leftCents <= 0) return no("refunded", "There's nothing left to refund on this item.");
  if (f.caseOpen) return no("case_open", "You already have an open case for this item.");
  if (p.sellerResponseHours === null) return no("policy_not_configured", OFF);

  let window: CaseWindow;
  if (kind === "RETURN") {
    if (f.returnTerms?.accepted === false) return no("no_returns", "The seller doesn't take returns on this item. If it never arrived or isn't as described, you can still report that.");
    const returns = returnsFor(f, p);
    if (returns === null) return no("policy_not_configured", OFF);
    if (f.deliveredAt === null) return no("not_yet", "You can ask for a return once this item is marked as delivered.");
    window = { opensAt: f.deliveredAt, closesAt: addDays(f.deliveredAt, returns.windowDays), windowDays: returns.windowDays, estimatedDeliveryAt: null };
  } else {
    if (p.protection === null) return no("policy_not_configured", OFF);
    const { windowDays } = p.protection;
    if (kind === "SERVICE_PROBLEM") {
      if (f.serviceEndedAt === null) return no("not_yet", "There's no visit on this order to report a problem with.");
      window = { opensAt: f.serviceEndedAt, closesAt: addDays(f.serviceEndedAt, windowDays), windowDays, estimatedDeliveryAt: null };
    } else {
      if (p.autoDeliveryDays === null) return no("policy_not_configured", OFF);
      const estimate = estimatedDelivery(f.paidAt, f.handlingDays, p.autoDeliveryDays);
      if (kind === "NOT_AS_DESCRIBED" && f.deliveredAt === null) return no("not_yet", "You can report this once the item is marked as delivered.");
      const opensAt = f.deliveredAt !== null && (kind === "NOT_AS_DESCRIBED" || f.deliveredAt < estimate) ? f.deliveredAt : estimate;
      window = { opensAt, closesAt: addDays(estimate, windowDays), windowDays, estimatedDeliveryAt: estimate };
    }
  }
  if (now.getTime() > window.closesAt.getTime()) return no("window_closed", "The time to do this ended on " + day(window.closesAt) + ".");
  if (now.getTime() < window.opensAt.getTime()) {
    return no("not_yet", kind === "SERVICE_PROBLEM" ? "You can report a problem once the visit is over." : "Your item may still be on its way. If it isn't there by " + day(window.opensAt) + ", you can report it here.");
  }
  return { ok: true, window };
}

/** Call it only after checkOpen() said yes. */
export function buildSnapshot(kind: CaseKind, f: Pick<LineFacts, "handlingDays" | "returnTerms">, p: CasePolicy, w: CaseWindow, now: Date): CaseSnapshot {
  if (p.sellerResponseHours === null) throw new Error("A case can't be opened without a response time.");
  const returns = returnsFor(f, p);
  const goodsEstimate = w.estimatedDeliveryAt !== null;
  return {
    version: 1, kind, openedAt: now.toISOString(), sellerResponseHours: p.sellerResponseHours,
    opensAt: w.opensAt.toISOString(), closesAt: w.closesAt.toISOString(), windowDays: w.windowDays,
    estimatedDeliveryAt: w.estimatedDeliveryAt?.toISOString() ?? null,
    handlingDays: goodsEstimate ? f.handlingDays : null,
    autoDeliveryDays: goodsEstimate ? p.autoDeliveryDays : null,
    returns: kind === "RETURN" && returns ? { shippingPayer: returns.shippingPayer, restockingFeeBps: returns.restockingFeeBps } : null,
    claimCap: kind === "RETURN" ? null : p.protection?.claimCap ?? null,
  };
}

export const sellerDueAt = (openedAt: Date, hours: number): Date => new Date(openedAt.getTime() + hours * HOUR_MS);

/** What `quantity` of the line cost the buyer, before tax, and never more than is left to refund. */
export function shareCents(a: { paidCents: number; lineQuantity: number; quantity: number; leftCents: number }): number {
  const share = a.quantity >= a.lineQuantity ? a.paidCents : Math.floor((a.paidCents * a.quantity) / a.lineQuantity);
  return Math.min(share, a.leftCents);
}

/** The most a case can ask for. A return, and the ordinary claim, stop at the item. The wider cap stops at this seller's part of the order. */
export const mostCents = (kind: CaseKind, claimCap: string | null, shares: { line: number; part: number }): number =>
  kind !== "RETURN" && claimCap === "order_amount_paid" ? shares.part : shares.line;

// ---- Moving one along ----

export const SELLER_ACTIONS = ["ACCEPT_REFUND", "OFFER_PARTIAL", "OFFER_REPLACEMENT", "APPROVE_RETURN", "DECLINE", "RETURN_RECEIVED"] as const;
export const BUYER_ACTIONS = ["RETURN_SENT", "ESCALATE", "WITHDRAW"] as const;
export type SellerAction = (typeof SELLER_ACTIONS)[number];
export type BuyerAction = (typeof BUYER_ACTIONS)[number];
export type CaseAction = SellerAction | BuyerAction | "TIME_OUT";
export type CaseActor = "BUYER" | "SELLER" | "SYSTEM";

const answer = { by: "SELLER", from: ["OPEN"], to: "SELLER_RESPONDED" } as const;

// RESOLVED isn't here: only an admin's decision ends a case that way, and that comes with SP-M5c.
const MOVES: Record<CaseAction, { by: CaseActor; from: readonly CaseStatus[]; to: CaseStatus }> = {
  ACCEPT_REFUND: answer,
  OFFER_PARTIAL: answer,
  OFFER_REPLACEMENT: answer,
  DECLINE: answer,
  APPROVE_RETURN: { by: "SELLER", from: ["OPEN"], to: "AWAITING_RETURN" },
  RETURN_SENT: { by: "BUYER", from: ["AWAITING_RETURN"], to: "RETURN_IN_TRANSIT" },
  RETURN_RECEIVED: { by: "SELLER", from: ["RETURN_IN_TRANSIT"], to: "RETURN_RECEIVED" },
  ESCALATE: { by: "BUYER", from: ["OPEN", "SELLER_RESPONDED", "AWAITING_RETURN", "RETURN_IN_TRANSIT", "RETURN_RECEIVED"], to: "ESCALATED" },
  // Not once the item is on its way back, or the buyer could end up with neither the item nor the money.
  WITHDRAW: { by: "BUYER", from: ["OPEN", "SELLER_RESPONDED", "AWAITING_RETURN", "ESCALATED"], to: "WITHDRAWN" },
  TIME_OUT: { by: "SYSTEM", from: ["OPEN"], to: "ESCALATED" },
};

export const PROPOSES: Partial<Record<CaseAction, CaseOutcome>> = { ACCEPT_REFUND: "REFUND_FULL", OFFER_PARTIAL: "REFUND_PARTIAL", OFFER_REPLACEMENT: "REPLACEMENT", DECLINE: "NO_REFUND" };

export interface CaseState {
  status: CaseStatus;
  kind: CaseKind;
  sellerDueAt: Date | null;
}

export type MoveCheck = { ok: true; to: CaseStatus } | { ok: false; code: string; message: string };

/** At the deadline exactly, the seller's time is up. */
export const isOverdue = (c: Pick<CaseState, "status" | "sellerDueAt">, now: Date): boolean => c.status === "OPEN" && c.sellerDueAt !== null && now.getTime() >= c.sellerDueAt.getTime();

export function checkMove(c: CaseState, action: CaseAction, by: CaseActor, now: Date): MoveCheck {
  const move = MOVES[action];
  if (move.by !== by) return { ok: false, code: "wrong_side", message: "That isn't yours to do on this case." };
  if (!move.from.includes(c.status)) return { ok: false, code: "wrong_status", message: "This case has moved on, so that can't be done now. Reload the page to see where it is." };
  if (action === "APPROVE_RETURN" && c.kind !== "RETURN" && c.kind !== "NOT_AS_DESCRIBED") return { ok: false, code: "wrong_kind", message: "There's nothing to send back in this case." };
  // An answer that comes in late still counts, until the case has gone to an admin.
  if (c.status === "OPEN" && (action === "ESCALATE" || action === "TIME_OUT") && !isOverdue(c, now)) {
    return { ok: false, code: "too_early", message: "The seller still has time to answer. You can bring us in once they've answered or their time is up." };
  }
  return { ok: true, to: move.to };
}

export const canMessage = (s: CaseStatus): boolean => !isFinished(s);
export const allowedActions = (c: CaseState, by: "BUYER" | "SELLER", now: Date): CaseAction[] =>
  (Object.keys(MOVES) as CaseAction[]).filter((a) => checkMove(c, a, by, now).ok);
