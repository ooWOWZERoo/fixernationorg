// Moves a seller's part of an order along: accepted, shipped, delivered, completed.
// Each move takes the order's lock, changes the row only if it is still in the status
// the move starts from, and writes its audit entry and notices in the same transaction.
// So two clicks at once do the move once. None of this looks at the marketplace
// switches: orders that were sold keep moving after it is turned off.
import type { DeliveredBy, Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { marketAuditTx, type AuditBy } from "./audit-row";
import { errorKind } from "./connect-errors";
import { MarketRuleError } from "./errors";
import {
  canCorrectTracking, canMove, checkShipment, completionBlock, payoutEligibleAt, snapshotPayoutDelay,
  type PayoutRules, type ShipmentInput, type SubStatus,
} from "./fulfilment-core";
import { GOODS_PART, lockOrder } from "./order-changes";
import { notifyFulfilment, sendPendingMarketNotifications } from "./order-notify";
import { auditRefusals, refuseOwnOrder } from "./party";
import { getPolicyNumber } from "./policy";
import { newSellerExtraDays } from "./reserve-core";
import { maskText } from "./scrub";
import { getMarketRules } from "./rules";

type Tx = Prisma.TransactionClient;
export type FulfilmentBy = AuditBy | "system";

const TX_OPTIONS = { timeout: 30_000, maxWait: 10_000 } as const;

const audited = (by: FulfilmentBy) => (by === "system" ? { actor: "system" as const } : by);

const NOT_NOW: Partial<Record<SubStatus, string>> = {
  PENDING: "This order hasn't been paid yet.",
  PAID: "This order hasn't been accepted or shipped yet.",
  ACCEPTED: "You've already accepted this order.",
  SHIPPED: "This order has already shipped.",
  DELIVERED: "This order has already been delivered.",
  COMPLETED: "This order is already complete.",
  CANCELED: "This order was canceled.",
  REFUNDED: "This order was refunded.",
};
const notNow = (status: SubStatus): MarketRuleError =>
  new MarketRuleError("wrong_status", (NOT_NOW[status] ?? "This order can't be changed right now.") + " Reload the page to see where it is.", 409);

const PAYOUT_RULES = ["payoutDelayDays", "newSellerDelayDays", "newSellerPeriodDays"] as const;

/** The order's lock first, so a hold, a refund or another click can't slip in between the read and the change. */
async function lockPart(tx: Tx, subOrderId: string, where: Prisma.MarketSubOrderWhereInput = {}) {
  const head = await tx.marketSubOrder.findFirst({ where: { AND: [{ id: subOrderId, order: { paidAt: { not: null } } }, GOODS_PART, where] }, select: { orderId: true } });
  if (!head) throw new MarketRuleError("not_found", "That order doesn't exist.", 404);
  await lockOrder(tx, head.orderId);
  return tx.marketSubOrder.findUniqueOrThrow({
    where: { id: subOrderId },
    select: { id: true, orderId: true, sellerId: true, status: true, acceptedAt: true, carrier: true, trackingNumber: true },
  });
}

/** Emails are saved with the move. They go out after it, and a failure here only delays them. */
const sendEmails = (orderId: string) =>
  sendPendingMarketNotifications({ orderId }).catch((err) => console.error("[market] shipping email not sent yet:", orderId, errorKind(err)));

export async function acceptSubOrder(a: { subOrderId: string; sellerId: string; by: AuditBy; now?: Date }): Promise<void> {
  const now = a.now ?? new Date();
  await db.$transaction(async (tx) => {
    const sub = await lockPart(tx, a.subOrderId, { sellerId: a.sellerId });
    if (!canMove(sub.status, "ACCEPTED")) throw notNow(sub.status);
    const moved = await tx.marketSubOrder.updateMany({ where: { id: sub.id, sellerId: a.sellerId, status: "PAID" }, data: { status: "ACCEPTED", acceptedAt: now } });
    if (moved.count !== 1) throw notNow(sub.status);
    await marketAuditTx(tx, "market.suborder.accepted", { ...a.by, resource: "MarketSubOrder", resourceId: sub.id, metadata: { orderId: sub.orderId, sellerId: sub.sellerId, from: "PAID", to: "ACCEPTED" } });
    await notifyFulfilment(tx, sub.id, "ACCEPTED");
  }, TX_OPTIONS);
}

function checked(input: ShipmentInput) {
  const c = checkShipment(input);
  if (!c.ok) throw new MarketRuleError("bad_tracking", c.error, 400);
  return c;
}

/** Straight from paid is fine: shipping something also means you accepted it. */
export async function shipSubOrder(a: { subOrderId: string; sellerId: string; input: ShipmentInput; by: AuditBy; now?: Date }): Promise<void> {
  const { carrier, trackingNumber } = checked(a.input);
  const now = a.now ?? new Date();
  const orderId = await db.$transaction(async (tx) => {
    const sub = await lockPart(tx, a.subOrderId, { sellerId: a.sellerId });
    if (!canMove(sub.status, "SHIPPED")) throw notNow(sub.status);
    const moved = await tx.marketSubOrder.updateMany({
      where: { id: sub.id, sellerId: a.sellerId, status: sub.status },
      data: { status: "SHIPPED", shippedAt: now, carrier, trackingNumber, ...(sub.acceptedAt ? {} : { acceptedAt: now }) },
    });
    if (moved.count !== 1) throw notNow(sub.status);
    await marketAuditTx(tx, "market.suborder.shipped", {
      ...a.by, resource: "MarketSubOrder", resourceId: sub.id,
      metadata: { orderId: sub.orderId, sellerId: sub.sellerId, from: sub.status, to: "SHIPPED", carrier, trackingNumber, acceptedWithShipping: sub.acceptedAt === null },
    });
    await notifyFulfilment(tx, sub.id, "SHIPPED");
    return sub.orderId;
  }, TX_OPTIONS);
  await sendEmails(orderId);
}

/** Until it is delivered. Every change is kept with the old and new details. Returns false when nothing was different. */
export async function correctTracking(a: { subOrderId: string; sellerId: string; input: ShipmentInput; by: AuditBy }): Promise<boolean> {
  const { carrier, trackingNumber } = checked(a.input);
  return db.$transaction(async (tx) => {
    const sub = await lockPart(tx, a.subOrderId, { sellerId: a.sellerId });
    if (!canCorrectTracking(sub.status)) {
      throw new MarketRuleError("wrong_status", "Tracking can only be changed while the order is on its way. Reload the page to see where it is.", 409);
    }
    if (sub.carrier === carrier && sub.trackingNumber === trackingNumber) return false;
    const moved = await tx.marketSubOrder.updateMany({ where: { id: sub.id, sellerId: a.sellerId, status: "SHIPPED" }, data: { carrier, trackingNumber } });
    if (moved.count !== 1) throw notNow(sub.status);
    await marketAuditTx(tx, "market.suborder.tracking_changed", {
      ...a.by, resource: "MarketSubOrder", resourceId: sub.id,
      metadata: { orderId: sub.orderId, sellerId: sub.sellerId, old: { carrier: sub.carrier, trackingNumber: sub.trackingNumber }, new: { carrier, trackingNumber } },
    });
    await notifyFulfilment(tx, sub.id, "TRACKING_CHANGED");
    return true;
  }, TX_OPTIONS);
}

/**
 * Marks a shipped part as delivered and works out when the seller can be paid, once.
 * Call it inside a transaction, after the order's lock. `guard` is anything else that
 * has to be true at the moment of the change. Returns false when the part wasn't shipped
 * any more, or the guard didn't match.
 */
export async function recordDelivery(
  tx: Tx,
  a: { subOrderId: string; now: Date; deliveredBy: DeliveredBy; rules: PayoutRules; by: FulfilmentBy; guard?: Prisma.MarketSubOrderWhereInput; reason?: string },
): Promise<boolean> {
  const sub = await tx.marketSubOrder.findUniqueOrThrow({
    where: { id: a.subOrderId },
    select: { orderId: true, sellerId: true, seller: { select: { tier: true, activatedAt: true } }, lines: { select: { termsSnapshot: true } } },
  });
  const snapshots = sub.lines.map((l) => l.termsSnapshot);
  const eligibleAt = payoutEligibleAt({
    deliveredAt: a.now,
    snapshot: snapshotPayoutDelay(snapshots, a.rules.payoutDelayDays),
    newSellerExtraDays: newSellerExtraDays(snapshots, await getPolicyNumber("holds.newSellerDays", tx)),
    tier: sub.seller.tier,
    activatedAt: sub.seller.activatedAt,
    rules: a.rules,
  });
  const moved = await tx.marketSubOrder.updateMany({
    where: { id: a.subOrderId, status: "SHIPPED", ...a.guard },
    data: { status: "DELIVERED", deliveredAt: a.now, deliveredBy: a.deliveredBy, payoutEligibleAt: eligibleAt },
  });
  if (moved.count !== 1) return false;
  await marketAuditTx(tx, "market.suborder.delivered", {
    ...audited(a.by), resource: "MarketSubOrder", resourceId: a.subOrderId,
    metadata: {
      orderId: sub.orderId, sellerId: sub.sellerId, from: "SHIPPED", to: "DELIVERED", deliveredBy: a.deliveredBy, payoutEligibleAt: eligibleAt,
      ...(a.reason ? { reason: maskText(a.reason) } : {}),
    },
  });
  await notifyFulfilment(tx, a.subOrderId, "DELIVERED", { by: a.deliveredBy });
  return true;
}

/** Says "already delivered" for a repeat click, and refuses anything that hasn't shipped. */
async function afterMiss(tx: Tx, subOrderId: string): Promise<"already"> {
  const { status } = await tx.marketSubOrder.findUniqueOrThrow({ where: { id: subOrderId }, select: { status: true } });
  if (status === "DELIVERED" || status === "COMPLETED") return "already";
  throw notNow(status);
}

/** The buyer says it arrived. That records the date and starts the payout wait; it doesn't skip it. */
export async function markReceivedByBuyer(a: { orderId: string; subOrderId: string; buyerId: string; by: AuditBy; now?: Date }): Promise<"delivered" | "already"> {
  const rules = await getMarketRules(PAYOUT_RULES);
  const now = a.now ?? new Date();
  const state = await db.$transaction(async (tx) => {
    const sub = await lockPart(tx, a.subOrderId, { orderId: a.orderId, order: { buyerId: a.buyerId } });
    if (sub.status !== "SHIPPED") return afterMiss(tx, sub.id);
    const done = await recordDelivery(tx, { subOrderId: sub.id, now, deliveredBy: "BUYER", rules, by: a.by, guard: { order: { buyerId: a.buyerId } } });
    return done ? ("delivered" as const) : afterMiss(tx, sub.id);
  }, TX_OPTIONS);
  return state;
}

export const MIN_REASON = 5;
export const MAX_REASON = 500;

/** An admin marks a shipped part delivered, and has to say why. It starts the payout wait, so nobody does it for their own order or shop. */
export async function markDeliveredByAdmin(a: { orderId: string; subOrderId: string; reason: string; by: AuditBy; now?: Date }): Promise<"delivered" | "already"> {
  const reason = a.reason.trim();
  if (reason.length < MIN_REASON || reason.length > MAX_REASON) {
    throw new MarketRuleError("reason_needed", "Say why, in " + MIN_REASON + " to " + MAX_REASON + " characters.", 400);
  }
  const rules = await getMarketRules(PAYOUT_RULES);
  const now = a.now ?? new Date();
  return auditRefusals(a.by, () => db.$transaction(async (tx) => {
    const sub = await lockPart(tx, a.subOrderId, { orderId: a.orderId });
    await refuseOwnOrder(tx, a.by, sub.orderId, "mark_delivered");
    if (sub.status !== "SHIPPED") return afterMiss(tx, sub.id);
    const done = await recordDelivery(tx, { subOrderId: sub.id, now, deliveredBy: "ADMIN", rules, by: a.by, reason });
    return done ? ("delivered" as const) : afterMiss(tx, sub.id);
  }, TX_OPTIONS));
}

export type CompleteResult = "completed" | "wrong_status" | "not_yet" | "held";

/**
 * For the payout sweep: a delivered part whose wait is over and that has no hold
 * becomes complete. Safe to call twice.
 */
export async function completeSubOrder(a: { subOrderId: string; now?: Date; by?: FulfilmentBy }): Promise<CompleteResult> {
  const now = a.now ?? new Date();
  const by = a.by ?? "system";
  return db.$transaction(async (tx) => {
    const head = await tx.marketSubOrder.findUnique({ where: { id: a.subOrderId }, select: { orderId: true } });
    if (!head) throw new MarketRuleError("not_found", "That order doesn't exist.", 404);
    await lockOrder(tx, head.orderId);
    const sub = await tx.marketSubOrder.findUniqueOrThrow({
      where: { id: a.subOrderId },
      select: { id: true, orderId: true, sellerId: true, status: true, payoutEligibleAt: true, _count: { select: { holds: { where: { releasedAt: null } } } } },
    });
    const block = completionBlock({ status: sub.status, payoutEligibleAt: sub.payoutEligibleAt, now, activeHolds: sub._count.holds });
    if (block) return block;
    const moved = await tx.marketSubOrder.updateMany({
      where: { id: sub.id, status: "DELIVERED", payoutEligibleAt: { lte: now }, holds: { none: { releasedAt: null } } },
      data: { status: "COMPLETED", completedAt: now },
    });
    if (moved.count !== 1) return "wrong_status" as const;
    await marketAuditTx(tx, "market.suborder.completed", { ...audited(by), resource: "MarketSubOrder", resourceId: sub.id, metadata: { orderId: sub.orderId, sellerId: sub.sellerId, from: "DELIVERED", to: "COMPLETED" } });
    return "completed" as const;
  }, TX_OPTIONS);
}
