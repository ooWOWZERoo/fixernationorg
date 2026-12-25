// Seller fulfilment rules: the order of statuses, tracking details, when delivery
// counts and when a seller's money can be paid. Pure: no imports, so tests can use it as it is.

export type SubStatus = "PENDING" | "PAID" | "ACCEPTED" | "SHIPPED" | "DELIVERED" | "COMPLETED" | "CANCELED" | "REFUNDED";

const DAY_MS = 86_400_000;
export const addDays = (from: Date, days: number): Date => new Date(from.getTime() + days * DAY_MS);

/**
 * Forward only. Paying can go straight to shipping, and that counts as accepting.
 * A seller can cancel until it ships. A full refund can happen at any point after paying.
 */
const NEXT: Record<SubStatus, SubStatus[]> = {
  PENDING: [],
  PAID: ["ACCEPTED", "SHIPPED", "CANCELED", "REFUNDED"],
  ACCEPTED: ["SHIPPED", "CANCELED", "REFUNDED"],
  SHIPPED: ["DELIVERED", "REFUNDED"],
  DELIVERED: ["COMPLETED", "REFUNDED"],
  COMPLETED: ["REFUNDED"],
  CANCELED: [],
  REFUNDED: [],
};

export const canMove = (from: SubStatus, to: SubStatus): boolean => NEXT[from].includes(to);

/** Every status a move to `to` may start from. For the `where status` guard on an update. */
export const movesInto = (to: SubStatus): SubStatus[] => (Object.keys(NEXT) as SubStatus[]).filter((from) => canMove(from, to));

/** Statuses a seller sees in their orders: paid, and everything after. */
export const SELLER_VISIBLE: SubStatus[] = ["PAID", "ACCEPTED", "SHIPPED", "DELIVERED", "COMPLETED", "CANCELED", "REFUNDED"];
/** Orders the seller still has to send. */
export const TO_SHIP: SubStatus[] = ["PAID", "ACCEPTED"];

/** Tracking can be fixed while the parcel is on its way, and not after delivery. */
export const canCorrectTracking = (status: SubStatus): boolean => status === "SHIPPED";

// ---- Tracking details ----

export const CARRIERS = ["USPS", "UPS", "FedEx", "DHL", "Other"] as const;
export type CarrierChoice = (typeof CARRIERS)[number];

export interface ShipmentInput {
  carrier: string;
  /** The carrier's name, when `carrier` is "Other". */
  otherCarrier?: string | null;
  trackingNumber: string;
}

export type CheckedShipment = { ok: true; carrier: string; trackingNumber: string } | { ok: false; error: string };

const TRACKING = /^[A-Z0-9-]{5,40}$/;
const CARRIER_NAME = /^[A-Za-z0-9][A-Za-z0-9 .&'-]{1,39}$/;

/**
 * What gets saved. A carrier is one from the list, or "Other" with its own name.
 * A tracking number is letters, digits and hyphens: spaces are dropped and the letters
 * are made capitals, since that is how carriers print them.
 */
export function checkShipment(input: ShipmentInput): CheckedShipment {
  const known = CARRIERS.find((c) => c === input.carrier);
  if (!known) return { ok: false, error: "Choose a carrier from the list." };
  let carrier: string = known;
  if (known === "Other") {
    const name = (input.otherCarrier ?? "").trim().replace(/\s+/g, " ");
    if (name === "") return { ok: false, error: "Enter the carrier's name." };
    if (!CARRIER_NAME.test(name)) return { ok: false, error: "Use 2 to 40 characters for the carrier's name: letters, numbers, spaces and . & ' -" };
    // Typing a listed carrier under "Other" would split one carrier into two spellings.
    carrier = CARRIERS.find((c) => c !== "Other" && c.toLowerCase() === name.toLowerCase()) ?? name;
    if (carrier.toLowerCase() === "other") return { ok: false, error: "Enter the carrier's name." };
  }
  const trackingNumber = input.trackingNumber.replace(/\s+/g, "").toUpperCase();
  if (trackingNumber === "") return { ok: false, error: "Enter the tracking number. Every order needs one." };
  if (!TRACKING.test(trackingNumber)) return { ok: false, error: "A tracking number uses letters, numbers and hyphens, and is 5 to 40 characters long." };
  return { ok: true, carrier, trackingNumber };
}

/** For the form: a saved carrier is either on the list or an "Other" name. */
export function carrierChoice(saved: string | null): { carrier: CarrierChoice; otherCarrier: string } {
  const listed = CARRIERS.find((c) => c !== "Other" && c === saved);
  if (listed) return { carrier: listed, otherCarrier: "" };
  return { carrier: "Other", otherCarrier: saved ?? "" };
}

// ---- Delivery ----

/** Shipped at least `autoDeliveryDays` ago, to the millisecond: day 13 isn't enough, day 14 is. */
export function isAutoDeliverable(a: { shippedAt: Date; now: Date; autoDeliveryDays: number }): boolean {
  return a.shippedAt.getTime() <= a.now.getTime() - a.autoDeliveryDays * DAY_MS;
}

export const autoDeliveryCutoff = (now: Date, autoDeliveryDays: number): Date => new Date(now.getTime() - autoDeliveryDays * DAY_MS);

export interface PayoutRules {
  payoutDelayDays: number;
  newSellerDelayDays: number;
  newSellerPeriodDays: number;
}

/** A number of days in the terms saved with an order line. Null when they don't name one, or it can't be used. */
export function termsDays(snapshot: unknown, field: "payoutDelayDays" | "holdDaysNewSeller" | "reserveReleaseDays"): number | null {
  const terms = snapshot && typeof snapshot === "object" ? (snapshot as { terms?: unknown }).terms : null;
  const days = terms && typeof terms === "object" ? (terms as Record<string, unknown>)[field] : null;
  return typeof days === "number" && Number.isInteger(days) && days >= 0 ? days : null;
}

/**
 * The payout wait an order was sold under. Each line's terms may name one; a line
 * that doesn't uses the setting, and the part waits for the longest. Null when no
 * line names one, which means the setting applies as it stands today.
 */
export function snapshotPayoutDelay(snapshots: unknown[], settingDays: number): number | null {
  const named = snapshots.map((s) => termsDays(s, "payoutDelayDays"));
  if (named.every((d) => d === null)) return null;
  return Math.max(...named.map((d) => d ?? settingDays));
}

export interface PayoutTiming {
  deliveredAt: Date;
  /** The wait the order was sold under, or null to use the setting. */
  snapshot: number | null;
  tier: "NEW" | "TRUSTED" | "TOP";
  activatedAt: Date | null;
  /** On top of the ordinary wait, for a new seller. Null or missing when that's off. */
  newSellerExtraDays?: number | null;
  rules: PayoutRules;
}

/** Days to wait after delivery. A new seller waits 14 in all, not 7 and then 14 more. The extra days count towards those 14, and can only make the wait longer. */
export function payoutDelayDays(a: PayoutTiming): number {
  const base = a.snapshot ?? a.rules.payoutDelayDays;
  // A seller with no start date can't be shown to be past the new-seller period.
  const age = a.activatedAt === null ? -1 : a.deliveredAt.getTime() - a.activatedAt.getTime();
  const isNew = a.tier === "NEW" && !(age >= a.rules.newSellerPeriodDays * DAY_MS);
  return isNew ? Math.max(base + (a.newSellerExtraDays ?? 0), a.rules.newSellerDelayDays) : base;
}

/** Worked out once, when delivery is recorded, and then saved. Nothing moves it afterwards. */
export const payoutEligibleAt = (a: PayoutTiming): Date => addDays(a.deliveredAt, payoutDelayDays(a));

/** Why a delivered part can't be completed yet, or null when it can. */
export function completionBlock(a: { status: SubStatus; payoutEligibleAt: Date | null; now: Date; activeHolds: number }): "wrong_status" | "not_yet" | "held" | null {
  if (a.status !== "DELIVERED") return "wrong_status";
  if (a.payoutEligibleAt === null || a.payoutEligibleAt.getTime() > a.now.getTime()) return "not_yet";
  return a.activeHolds > 0 ? "held" : null;
}

// ---- The handling-time chip ----

export type HandlingState = "none" | "ok" | "due_soon" | "late";

/** A warning for the seller, nothing more: an order is never canceled for being slow. */
export function handlingState(a: { status: SubStatus; paidAt: Date | null; handlingDays: number | null; now: Date }): HandlingState {
  if (!TO_SHIP.includes(a.status) || a.paidAt === null || a.handlingDays === null) return "none";
  const left = addDays(a.paidAt, a.handlingDays).getTime() - a.now.getTime();
  return left < 0 ? "late" : left <= DAY_MS ? "due_soon" : "ok";
}

// ---- The delivery address, for the seller's own paid part only ----

/** The lines to print, from what Stripe took at checkout. Anything that isn't text is left out. */
export function addressLines(value: unknown): string[] {
  if (!value || typeof value !== "object") return [];
  const { name, address } = value as { name?: unknown; address?: unknown };
  const text = (v: unknown) => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);
  const a = address && typeof address === "object" ? (address as Record<string, unknown>) : {};
  const region = [text(a.city), [text(a.state), text(a.postalCode)].filter(Boolean).join(" ") || null].filter(Boolean).join(", ");
  return [text(name), text(a.line1), text(a.line2), region || null, text(a.country)].filter((l): l is string => l !== null);
}
