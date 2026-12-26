// Payout holds. This is the only file that writes them, so every hold has an audit
// entry and lifting one kind can never lift another. Run these in a transaction.
import type { PayoutHoldReason, Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { marketAuditTx, type AuditBy } from "./audit-row";
import { collectedCents, collectedPart } from "./booking-core";
import { MarketRuleError } from "./errors";
import { flagForReview, lockOrder } from "./order-changes";
import { LATE_BALANCE_REF, MAX_NOTE, MIN_NOTE, REVIEW_RELEASE_WARNING, UNPAID_BALANCE_NOTE, isRefundOnly } from "./order-text";
import { auditRefusals, refuseOwnOrder } from "./party";
import { lineLeft, shippingLeft } from "./refund-core";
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
  // What it says is on the hold itself.
  await marketAuditTx(tx, "market.payout.hold_placed", {
    ...audited(a.by), resource: "MarketPayoutHold", resourceId: hold.id,
    metadata: { orderId, subOrderId: a.subOrderId, sellerId, reason: a.reason, refId },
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
 * Leaves a note for an admin, with a hold of its own on every part it's about (all of them
 * when none are named). A note without a hold would be lost with the next release.
 * False when the order already says this. Call lockOrder() first.
 */
export async function holdForReview(tx: Tx, a: { orderId: string; subOrderIds?: string[]; refId: string; note: string; by: By; now: Date }): Promise<boolean> {
  const isNew = await flagForReview(tx, a.orderId, a.note);
  const hold = { reason: "SELLER_REVIEW" as const, refId: a.refId, note: a.note, by: a.by, now: a.now };
  if (a.subOrderIds) for (const subOrderId of a.subOrderIds) await placePayoutHold(tx, { ...hold, subOrderId });
  else await holdWholeOrder(tx, { ...hold, orderId: a.orderId });
  return isNew;
}

/**
 * Lifts exactly one hold. Any other hold on the same part stays. The order's review
 * note then says what its open review holds say, and goes away with the last one.
 * Returns false when somebody else already lifted it. Call lockOrder() first.
 */
export async function releasePayoutHold(tx: Tx, a: { holdId: string; note: string; by: By; now: Date }): Promise<boolean> {
  const { count } = await tx.marketPayoutHold.updateMany({ where: { id: a.holdId, releasedAt: null }, data: { releasedAt: a.now, releasedBy: byId(a.by) } });
  if (count === 0) return false;
  const hold = await tx.marketPayoutHold.findUniqueOrThrow({ where: { id: a.holdId }, include: { subOrder: { select: { orderId: true } } } });
  const { orderId } = hold.subOrder;
  // Why it was released is kept nowhere else.
  await marketAuditTx(tx, "market.payout.hold_released", {
    ...audited(a.by), resource: "MarketPayoutHold", resourceId: hold.id,
    metadata: { orderId, subOrderId: hold.subOrderId, sellerId: hold.sellerId, reason: hold.reason, refId: hold.refId, note: maskText(a.note) },
  });
  if (hold.reason === "SELLER_REVIEW") await rebuildReview(tx, { ...a, orderId });
  return true;
}

/** The notes on the review holds that are still open, oldest first, are the order's review note. */
async function rebuildReview(tx: Tx, a: { orderId: string; note: string; by: By; finish?: boolean }): Promise<void> {
  const open = await tx.marketPayoutHold.findMany({ where: { subOrder: { orderId: a.orderId }, reason: "SELLER_REVIEW", releasedAt: null }, orderBy: [{ placedAt: "asc" }, { id: "asc" }], select: { note: true } });
  const { reviewReason } = await tx.marketOrder.findUniqueOrThrow({ where: { id: a.orderId }, select: { reviewReason: true } });
  // An unpaid balance is for an admin to see, but the seller is still paid their deposit, so its note has no hold.
  const unpaid = !a.finish && reviewReason?.split("\n").includes(UNPAID_BALANCE_NOTE) ? [UNPAID_BALANCE_NOTE] : [];
  const left = [...new Set([...unpaid, ...open.flatMap((h) => (h.note ? [h.note] : []))])].join("\n") || null;
  if (reviewReason === left) return;
  await tx.marketOrder.update({ where: { id: a.orderId }, data: { reviewReason: left } });
  await marketAuditTx(tx, left === null ? "market.order.review_cleared" : "market.order.review_updated", { ...audited(a.by), resource: "MarketOrder", resourceId: a.orderId, metadata: { reviewReason: reviewReason && maskText(reviewReason), left: left && maskText(left), note: maskText(a.note) } });
}

/**
 * For a hold that only a refund can settle: whether the buyer still has to get that money. That's the one a cancel leaves
 * when its refund failed, and the one for a balance that came in after the booking was refunded. Null for every other hold.
 */
async function refundStillOwed(tx: Tx, hold: { subOrderId: string; refId: string }): Promise<boolean | null> {
  const failed = await tx.marketRefund.findFirst({ where: { id: hold.refId, status: "FAILED", nonce: { startsWith: "cancel:" } }, select: { id: true } });
  const saved = await tx.marketSubOrder.findUniqueOrThrow({ where: { id: hold.subOrderId }, include: { lines: true, order: { select: { payments: { select: { status: true, amountCents: true } } } } } });
  if (!failed && !isRefundOnly(saved.status, hold.refId)) return null;
  // For a booking, only what the buyer paid can be owed back.
  const part = saved.lines.some((l) => l.type === "SERVICE") ? collectedPart(saved, collectedCents(saved.order.payments)) : saved;
  if (shippingLeft(part) > 0 || part.lines.some((l) => lineLeft(l) > 0)) return true;
  // The totals already count a refund that Stripe hasn't confirmed.
  return (await tx.marketRefund.count({ where: { orderId: saved.orderId, status: "PENDING" } })) > 0;
}

const openReviewHolds = (tx: Tx, orderId: string) =>
  tx.marketPayoutHold.findMany({ where: { subOrder: { orderId }, reason: "SELLER_REVIEW", releasedAt: null }, select: { id: true, subOrderId: true, refId: true }, orderBy: { id: "asc" } });

/** A part whose hold only a refund could settle has now been refunded in full, so the hold goes. Call lockOrder() first. */
export async function releaseResentCancels(tx: Tx, a: { orderId: string; now: Date }): Promise<void> {
  for (const h of await openReviewHolds(tx, a.orderId)) {
    if ((await refundStillOwed(tx, h)) === false) await releasePayoutHold(tx, { holdId: h.id, note: h.refId === LATE_BALANCE_REF ? "The late balance was refunded." : "The refund for the canceled part was sent again and went through.", by: "system", now: a.now });
  }
}

// ---- What a Super Admin can do, but not for an order they bought or a shop they work for ----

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
  await auditRefusals(a.by, () => db.$transaction(async (tx) => {
    const sub = await tx.marketSubOrder.findFirst({ where: { id: a.subOrderId, order: { payments: { some: { status: "PAID" } } } }, select: { orderId: true } });
    if (!sub) throw gone("paid order");
    await lockOrder(tx, sub.orderId);
    await refuseOwnOrder(tx, a.by, sub.orderId, "hold_place");
    if (!(await placePayoutHold(tx, { subOrderId: a.subOrderId, reason: "MANUAL", note, by: a.by, now: new Date() }))) {
      throw new MarketRuleError("already_held", "An admin hold is already on this part of the order.");
    }
  }, TX_OPTIONS));
}

/** After a review the seller can be paid in full, so the admin has to say they know. */
function requireConfirmed(confirmed: boolean): void {
  if (!confirmed) throw new MarketRuleError("confirm_needed", REVIEW_RELEASE_WARNING + " Tick the box to confirm.", 400);
}

const refundOwed = (hold: { refId: string }) =>
  new MarketRuleError("refund_owed", hold.refId === LATE_BALANCE_REF
    ? "This booking was already refunded, so the seller can't be paid for it. Refund the balance from this page, and the review closes once that goes through. If you already refunded it in Stripe, don't send it again."
    : "This was canceled, but we have no record of the buyer getting their refund. This review stays open until that refund goes through from this page. If you already refunded it in Stripe, don't send it again.");

export async function releaseHold(a: { holdId: string; note: string; confirmed?: boolean; by: AuditBy }): Promise<void> {
  const note = requireNote(a.note);
  await auditRefusals(a.by, () => db.$transaction(async (tx) => {
    const hold = await tx.marketPayoutHold.findUnique({ where: { id: a.holdId }, select: { reason: true, refId: true, subOrderId: true, subOrder: { select: { orderId: true } } } });
    if (!hold) throw gone("hold");
    if (hold.reason === "SELLER_REVIEW") requireConfirmed(a.confirmed ?? false);
    await lockOrder(tx, hold.subOrder.orderId);
    await refuseOwnOrder(tx, a.by, hold.subOrder.orderId, "hold_release");
    if (hold.reason === "SELLER_REVIEW" && (await refundStillOwed(tx, hold))) throw refundOwed(hold);
    if (!(await releasePayoutHold(tx, { holdId: a.holdId, note, by: a.by, now: new Date() }))) throw new MarketRuleError("already_released", "This hold was already released. Reload the page.");
  }, TX_OPTIONS));
}

/**
 * Finishes a review: every review hold on the order goes, and so does its note. Dispute and
 * admin holds stay, and so does one for a canceled or refunded part whose buyer is still owed money.
 */
export async function finishReview(a: { orderId: string; note: string; confirmed?: boolean; by: AuditBy }): Promise<{ released: number }> {
  const note = requireNote(a.note);
  requireConfirmed(a.confirmed ?? false);
  return auditRefusals(a.by, () => db.$transaction(async (tx) => {
    await lockOrder(tx, a.orderId);
    await refuseOwnOrder(tx, a.by, a.orderId, "review_finish");
    const order = await tx.marketOrder.findUnique({ where: { id: a.orderId }, select: { reviewReason: true } });
    if (!order) throw gone("order");
    const open = await openReviewHolds(tx, a.orderId);
    const holds: typeof open = [];
    for (const h of open) if (!(await refundStillOwed(tx, h))) holds.push(h);
    if (open.length > 0 && holds.length === 0) throw refundOwed(open[0]);
    if (holds.length === 0 && order.reviewReason === null) throw new MarketRuleError("nothing_to_review", "This order isn't waiting for a review any more. Reload the page.");
    for (const h of holds) await releasePayoutHold(tx, { holdId: h.id, note, by: a.by, now: new Date() });
    // For a note that has no hold of its own.
    await rebuildReview(tx, { orderId: a.orderId, note, by: a.by, finish: true });
    return { released: holds.length };
  }, TX_OPTIONS));
}
