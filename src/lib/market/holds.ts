// Payout holds. This is the only file that writes them, so every hold has an audit
// entry and lifting one kind can never lift another. Run these in a transaction.
import type { PayoutHoldReason, Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { marketAuditTx, type AuditBy } from "./audit-row";
import { MarketRuleError } from "./errors";
import { lockOrder } from "./order-changes";
import { maskText } from "./scrub";

type Tx = Prisma.TransactionClient;
type By = AuditBy | "system";

const audited = (by: By) => (by === "system" ? { actor: "system" as const } : by);
const byId = (by: By) => (by === "system" ? "system:market" : by.actor.id ?? "unknown");

export interface PlaceHold {
  subOrderId: string;
  reason: PayoutHoldReason;
  /** What it's about, such as the dispute id. */
  refId?: string;
  note: string;
  by: By;
  now: Date;
}

/** Stops the payout for one seller's part. False when it already has this very hold. Call lockOrder() first. */
export async function placePayoutHold(tx: Tx, a: PlaceHold): Promise<boolean> {
  const refId = a.refId ?? "";
  if (await tx.marketPayoutHold.findFirst({ where: { subOrderId: a.subOrderId, reason: a.reason, refId, releasedAt: null }, select: { id: true } })) return false;
  const { orderId, sellerId } = await tx.marketSubOrder.findUniqueOrThrow({ where: { id: a.subOrderId }, select: { orderId: true, sellerId: true } });
  const hold = await tx.marketPayoutHold.create({
    data: { subOrderId: a.subOrderId, sellerId, reason: a.reason, refId, note: a.note, placedBy: byId(a.by), placedAt: a.now },
    select: { id: true },
  });
  await marketAuditTx(tx, "market.payout_hold.placed", {
    ...audited(a.by), resource: "MarketPayoutHold", resourceId: hold.id,
    metadata: { orderId, subOrderId: a.subOrderId, sellerId, reason: a.reason, refId, note: maskText(a.note) },
  });
  return true;
}

/** Stops payouts on every seller's part of the order. Returns how many holds were added. */
export async function holdWholeOrder(tx: Tx, a: Omit<PlaceHold, "subOrderId"> & { orderId: string }): Promise<number> {
  const { orderId, ...hold } = a;
  const parts = await tx.marketSubOrder.findMany({ where: { orderId }, select: { id: true }, orderBy: { id: "asc" } });
  let placed = 0;
  for (const p of parts) if (await placePayoutHold(tx, { ...hold, subOrderId: p.id })) placed += 1;
  return placed;
}

/**
 * Lifts exactly one hold. Any other hold on the same part stays. When it was the
 * order's last review hold, the review note goes too, and the audit entry keeps
 * its words. Returns false when somebody else already lifted it. Call lockOrder() first.
 */
export async function releasePayoutHold(tx: Tx, a: { holdId: string; note: string; by: By; now: Date }): Promise<boolean> {
  const { count } = await tx.marketPayoutHold.updateMany({ where: { id: a.holdId, releasedAt: null }, data: { releasedAt: a.now, releasedBy: byId(a.by) } });
  if (count === 0) return false;
  const hold = await tx.marketPayoutHold.findUniqueOrThrow({ where: { id: a.holdId }, include: { subOrder: { select: { orderId: true } } } });
  const { orderId } = hold.subOrder;
  await marketAuditTx(tx, "market.payout_hold.released", {
    ...audited(a.by), resource: "MarketPayoutHold", resourceId: hold.id,
    metadata: { orderId, subOrderId: hold.subOrderId, sellerId: hold.sellerId, reason: hold.reason, refId: hold.refId, note: maskText(a.note) },
  });
  if (hold.reason === "SELLER_REVIEW") await clearReviewIfDone(tx, { ...a, orderId });
  return true;
}

async function clearReviewIfDone(tx: Tx, a: { orderId: string; note: string; by: By }): Promise<boolean> {
  if (await tx.marketPayoutHold.findFirst({ where: { subOrder: { orderId: a.orderId }, reason: "SELLER_REVIEW", releasedAt: null }, select: { id: true } })) return false;
  const { reviewReason } = await tx.marketOrder.findUniqueOrThrow({ where: { id: a.orderId }, select: { reviewReason: true } });
  if (reviewReason === null) return false;
  await tx.marketOrder.update({ where: { id: a.orderId }, data: { reviewReason: null } });
  await marketAuditTx(tx, "market.order.review_cleared", { ...audited(a.by), resource: "MarketOrder", resourceId: a.orderId, metadata: { reviewReason, note: maskText(a.note) } });
  return true;
}

// ---- What a Super Admin can do ----

export const MIN_NOTE = 5;
export const MAX_NOTE = 500;

/** Trimmed, or a refusal. Every hold, release and refund says why. */
export function requireNote(note: string): string {
  const text = note.trim();
  if (text.length < MIN_NOTE || text.length > MAX_NOTE) throw new MarketRuleError("reason_needed", "Say why, in " + MIN_NOTE + " to " + MAX_NOTE + " characters.", 400);
  return text;
}

const TX_OPTIONS = { timeout: 30_000, maxWait: 10_000 } as const;
const gone = (what: string) => new MarketRuleError("not_found", "That " + what + " doesn't exist.", 404);

export async function placeManualHold(a: { subOrderId: string; note: string; by: AuditBy }): Promise<void> {
  const note = requireNote(a.note);
  await db.$transaction(async (tx) => {
    const sub = await tx.marketSubOrder.findFirst({ where: { id: a.subOrderId, order: { payments: { some: { status: "PAID" } } } }, select: { orderId: true } });
    if (!sub) throw gone("paid order");
    await lockOrder(tx, sub.orderId);
    if (!(await placePayoutHold(tx, { subOrderId: a.subOrderId, reason: "MANUAL", note, by: a.by, now: new Date() }))) {
      throw new MarketRuleError("already_held", "An admin hold is already on this part of the order.");
    }
  }, TX_OPTIONS);
}

export async function releaseHold(a: { holdId: string; note: string; by: AuditBy }): Promise<void> {
  const note = requireNote(a.note);
  await db.$transaction(async (tx) => {
    const hold = await tx.marketPayoutHold.findUnique({ where: { id: a.holdId }, select: { subOrder: { select: { orderId: true } } } });
    if (!hold) throw gone("hold");
    await lockOrder(tx, hold.subOrder.orderId);
    if (!(await releasePayoutHold(tx, { holdId: a.holdId, note, by: a.by, now: new Date() }))) throw new MarketRuleError("already_released", "This hold was already released. Reload the page.");
  }, TX_OPTIONS);
}

/** Finishes a review: every review hold on the order goes, and so does its note. Dispute and admin holds stay. */
export async function finishReview(a: { orderId: string; note: string; by: AuditBy }): Promise<{ released: number }> {
  const note = requireNote(a.note);
  return db.$transaction(async (tx) => {
    await lockOrder(tx, a.orderId);
    const order = await tx.marketOrder.findUnique({ where: { id: a.orderId }, select: { reviewReason: true } });
    if (!order) throw gone("order");
    const holds = await tx.marketPayoutHold.findMany({ where: { subOrder: { orderId: a.orderId }, reason: "SELLER_REVIEW", releasedAt: null }, select: { id: true }, orderBy: { id: "asc" } });
    if (holds.length === 0 && order.reviewReason === null) throw new MarketRuleError("nothing_to_review", "This order isn't waiting for a review any more. Reload the page.");
    for (const h of holds) await releasePayoutHold(tx, { holdId: h.id, note, by: a.by, now: new Date() });
    // Some notes come without a hold.
    if (holds.length === 0) await clearReviewIfDone(tx, { orderId: a.orderId, note, by: a.by });
    return { released: holds.length };
  }, TX_OPTIONS);
}
