// Refunds. Every rule is here and the routes only call it. A refund is saved before
// Stripe is asked, and each later step leaves its mark (the ledger, the waiver, what was
// taken back from the seller), so one that was cut off carries on where it stopped.
// The marketplace switches aren't looked at: a buyer who paid can always be refunded.
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { marketAuditTx, type AuditBy } from "./audit-row";
import { reverseLineCommission } from "./commission";
import { errorKind, isRefusal, refusalText } from "./connect-errors";
import { MarketRuleError } from "./errors";
import { canMove, movesInto } from "./fulfilment-core";
import { getGateway, type StripeGateway } from "./gateway";
import { idempotencyKeyFor } from "./gateway/guards";
import type { RefundInfo } from "./gateway/types";
import { holdForReview, releasePayoutHold, releaseResentCancels, requireNote } from "./holds";
import { postJournal } from "./ledger";
import { restoreVariantStock } from "./listing-stock";
import { lockOrder } from "./order-changes";
import { alertAdmins, notifyCanceled, notifyRefunded, sendPendingMarketNotifications } from "./order-notify";
import { settleProcessingFee } from "./processing-fee";
import { cardFeeShare, everythingLeft, planRefund, planReversals, refundEntries, refundsAll, shippingLeft, lineLeft, waiverEntries, type PartShare, type RefundPlan, type RefundRequest } from "./refund-core";
import { againEntries, buyerMayHaveIt, firstIdOf, settledBefore, triesOf } from "./refund-again";
import { reserveCovers } from "./reserve-core";
import { resumeReversals, takeBack } from "./reversals";
import { maskText } from "./scrub";
import { STALE_MS, TX_OPTIONS, actorOf, assertSameMode, audited, findInPages, newId, owedOn, type PayoutBy } from "./transfers";

type Tx = Prisma.TransactionClient;
type LoadGateway = () => Promise<StripeGateway>;

const loadParts = (tx: Tx, orderId: string) => tx.marketSubOrder.findMany({ where: { orderId }, orderBy: { id: "asc" }, include: { seller: { select: { displayName: true } }, lines: { orderBy: { id: "asc" } } } });
type Part = Awaited<ReturnType<typeof loadParts>>[number];

/** The one payment to refund from, or a refusal that says why there can't be a refund now. Call lockOrder() first when it matters. */
async function refundablePayment(tx: Tx, orderId: string) {
  const order = await tx.marketOrder.findUnique({ where: { id: orderId }, select: { simulated: true, paidAt: true, payments: { where: { status: "PAID" } } } });
  if (!order) throw new MarketRuleError("not_found", "That order doesn't exist.", 404);
  const [payment, extra] = order.payments;
  if (!payment?.stripePaymentIntentId) throw new MarketRuleError("not_paid", "This order has no recorded payment, so there's nothing to refund.");
  if (extra) throw new MarketRuleError("two_payments", "This order was paid more than once. Sort it out in Stripe first.");
  if (await openDispute(tx, orderId)) throw new MarketRuleError("disputed", "The buyer's bank has opened a dispute on this payment, so it can't be refunded. The bank decides who gets the money.");
  if (await tx.marketRefund.findFirst({ where: { paymentId: payment.id, status: "PENDING" }, select: { id: true } })) {
    throw new MarketRuleError("refund_running", "Another refund on this order isn't finished yet. Wait for that one first.");
  }
  return { ...payment, paymentIntentId: payment.stripePaymentIntentId, orderSimulated: order.simulated };
}

/** A bank dispute that's still open on any part of the order, or null. */
export const openDispute = (tx: Tx, orderId: string) => tx.marketPayoutHold.findFirst({ where: { subOrder: { orderId }, reason: "CHARGEBACK", releasedAt: null }, select: { id: true } });

// ---- Showing it before it's done ----

export interface PartPreview {
  subOrderId: string;
  shop: string;
  /** What leaves the seller's earnings on this order. */
  sellerCents: number;
  /** The card fee on this share. Null while Stripe hasn't told us. */
  cardFeeCents: number | null;
  /** Paid from the seller's reserve on this order, before anything is taken back. */
  reserveCents: number;
  /** Taken back from what we already sent the seller. */
  takeBackCents: number;
  /** What the seller will owe us on this order afterwards, if everything goes through. */
  willOweCents: number;
}

export interface RefundPreview {
  amountCents: number;
  taxCents: number;
  shippingCents: number;
  /** Our fee that goes back to the sellers. */
  feeCents: number;
  /** Our part of the discount that we get back. */
  discountCents: number;
  commissionCents: number;
  /** Who carries the card fee: one of these two is zero. Null while it isn't known. */
  sellerCardFeeCents: number | null;
  ourCardFeeCents: number | null;
  parts: PartPreview[];
}

const nullableSum = (values: (number | null)[]): number | null => (values.some((v) => v === null) ? null : values.reduce<number>((n, v) => n + (v ?? 0), 0));

/** `newDebtCents` is what the refund adds to what the seller owes. Nothing, when it's in the ledger already. */
async function previewPart(tx: Tx, part: Part, a: { sellerCents: number; newDebtCents: number; cardFeeCents: number | null; waive: boolean }): Promise<PartPreview> {
  const waived = a.waive ? a.cardFeeCents ?? 0 : 0;
  const owes = a.newDebtCents - waived - (await owedOn(tx, part.id));
  const sent = await tx.marketTransfer.findMany({ where: { subOrderId: part.id, status: { not: "FAILED" } }, select: { id: true, amountCents: true, reversedCents: true } });
  const reserve = await tx.marketSellerReserve.findUnique({ where: { subOrderId: part.id } });
  const reserveCents = reserveCovers(Math.min(a.sellerCents - waived, owes), reserve);
  const takeBackCents = planReversals({ refundCents: a.sellerCents - waived - reserveCents, debtCents: owes - reserveCents, transfers: sent.map((t) => ({ id: t.id, leftCents: t.amountCents - t.reversedCents })) }).reduce((n, r) => n + r.cents, 0);
  return { subOrderId: part.id, shop: part.seller.displayName, sellerCents: a.sellerCents, cardFeeCents: a.cardFeeCents, reserveCents, takeBackCents, willOweCents: Math.max(0, owes - reserveCents - takeBackCents) };
}

/** Changes nothing. Refuses for the same reasons the refund itself would. */
export async function previewRefund(a: { orderId: string; request: RefundRequest; waive: boolean }): Promise<RefundPreview> {
  return db.$transaction(async (tx) => {
    await refundablePayment(tx, a.orderId);
    const parts = await loadParts(tx, a.orderId);
    const plan = planRefund(parts, a.request);
    const rows: PartPreview[] = [];
    for (const s of plan.parts) {
      const part = parts.find((p) => p.id === s.subOrderId)!;
      rows.push(await previewPart(tx, part, { sellerCents: s.sellerCents, newDebtCents: s.sellerCents, cardFeeCents: cardFeeShare(s, part.lines), waive: a.waive }));
    }
    const cardFee = nullableSum(rows.map((r) => r.cardFeeCents));
    return {
      amountCents: plan.amountCents, taxCents: plan.taxCents, shippingCents: plan.shippingCents,
      feeCents: plan.parts.reduce((n, p) => n + p.feeCents, 0),
      discountCents: plan.parts.reduce((n, p) => n + p.discountCents, 0),
      commissionCents: plan.parts.reduce((n, p) => n + p.lines.reduce((m, l) => m + l.commissionCents, 0), 0),
      sellerCardFeeCents: a.waive ? 0 : cardFee, ourCardFeeCents: a.waive ? cardFee : 0,
      parts: rows,
    };
  }, TX_OPTIONS);
}

/** The same for a refund that came back and is sent again. What the seller already covered isn't asked for twice. */
export async function previewRefundAgain(a: { orderId: string; firstId: string; waive: boolean }): Promise<RefundPreview> {
  return db.$transaction(async (tx) => {
    await refundablePayment(tx, a.orderId);
    const { first } = await cameBack(tx, a);
    const parts = await loadParts(tx, a.orderId);
    const rows: PartPreview[] = [];
    for (const s of partsOf(first)) {
      const part = parts.find((p) => p.id === s.subOrderId)!;
      const before = await settledBefore(tx, { id: null, nonce: "again:" + a.firstId }, part.id);
      rows.push(await previewPart(tx, part, { sellerCents: Math.max(0, s.sellerCents - before.coveredCents), newDebtCents: 0, cardFeeCents: before.feeWaived ? 0 : cardFeeShare(s, part.lines), waive: a.waive }));
    }
    const cardFee = nullableSum(rows.map((r) => r.cardFeeCents));
    return {
      amountCents: first.amountCents, taxCents: first.taxCents, shippingCents: first.shippingCents, feeCents: 0, discountCents: 0, commissionCents: 0,
      sellerCardFeeCents: a.waive ? 0 : cardFee, ourCardFeeCents: a.waive ? cardFee : 0, parts: rows,
    };
  }, TX_OPTIONS);
}

/** The refund that came back, or a refusal when one of its tries is on its way or arrived. */
async function cameBack(tx: Tx, a: { orderId: string; firstId: string }) {
  const tries = await triesOf(tx, a.firstId);
  const first = tries.find((t) => t.id === a.firstId && t.orderId === a.orderId);
  if (!first) throw new MarketRuleError("not_found", "That refund doesn't exist.", 404);
  if (tries.some((t) => t.status !== "FAILED")) throw new MarketRuleError("refunded_already", "This refund was already sent again. Reload the page.");
  return { first };
}

// ---- Saving it ----

interface NewRefund {
  orderId: string;
  subOrderId: string | null;
  request: RefundRequest;
  reason: string;
  waiverReason: string | null;
  nonce: string;
  by: AuditBy;
}

/** Counts the amounts as refunded straight away, so a second refund can't give the same money back. Call lockOrder() first. */
async function saveRefund(tx: Tx, a: NewRefund): Promise<{ id: string; plan: RefundPlan }> {
  const payment = await refundablePayment(tx, a.orderId);
  const plan = planRefund(await loadParts(tx, a.orderId), a.request);
  if (plan.amountCents <= 0) throw new MarketRuleError("nothing_to_refund", "There's nothing to refund. Enter an amount above zero.", 400);
  if (plan.amountCents > payment.totalCents - payment.refundedCents) throw new MarketRuleError("refund_too_much", "That's more than is left of this payment.", 400);
  const id = newId("mrf_");
  await tx.marketRefund.create({
    data: {
      id, orderId: a.orderId, paymentId: payment.id, subOrderId: a.subOrderId ?? (plan.parts.length === 1 ? plan.parts[0].subOrderId : null),
      amountCents: plan.amountCents, shippingCents: plan.shippingCents, taxCents: plan.taxCents, reason: a.reason, initiatedBy: a.by.actor.id ?? "unknown", nonce: a.nonce,
      processingWaived: a.waiverReason !== null, waiverReason: a.waiverReason, allocation: plan.parts as unknown as Prisma.InputJsonValue, simulated: payment.orderSimulated,
    },
  });
  await count(tx, { paymentId: payment.id, amountCents: plan.amountCents }, plan.parts, 1);
  await marketAuditTx(tx, "market.refund.started", {
    ...a.by, resource: "MarketRefund", resourceId: id,
    metadata: { orderId: a.orderId, paymentId: payment.id, amountCents: plan.amountCents, taxCents: plan.taxCents, shippingCents: plan.shippingCents, parts: plan.parts, reason: maskText(a.reason), waiverReason: a.waiverReason && maskText(a.waiverReason), simulated: payment.orderSimulated },
  });
  return { id, plan };
}

/** Adds the refund to the running totals, or takes it off again. */
async function count(tx: Tx, refund: { paymentId: string; amountCents: number }, parts: PartShare[], sign: 1 | -1): Promise<void> {
  await tx.marketPayment.update({ where: { id: refund.paymentId }, data: { refundedCents: { increment: sign * refund.amountCents } } });
  for (const p of parts) {
    if (p.shippingCents > 0) await tx.marketSubOrder.update({ where: { id: p.subOrderId }, data: { shippingRefundedCents: { increment: sign * p.shippingCents } } });
    for (const l of p.lines) if (l.cents > 0) await tx.marketOrderLine.update({ where: { id: l.lineId }, data: { refundedCents: { increment: sign * l.cents } } });
  }
}

export type RefundState =
  /** The buyer's money is on its way and everything is in the ledger. */
  | "done"
  /** Stripe took it, but some steps wait for an answer. The daily run finishes them. */
  | "finishing"
  /** We don't know yet whether Stripe has it. */
  | "waiting"
  | "failed";

export interface RefundResult {
  refundId: string;
  state: RefundState;
  failure: string | null;
}

export interface StartRefund {
  orderId: string;
  request: RefundRequest;
  reason: string;
  /** Null unless we take over the card fee. Then it says why. */
  waiverReason: string | null;
  /** From the form, once per refund. Sending the form twice refunds once. */
  nonce: string;
  /** What the admin saw. If it isn't the same any more, nothing happens. */
  expectedCents: number;
  by: AuditBy;
}

/** A refund a Super Admin decided on. The route checks that it is one. */
export async function startRefund(a: StartRefund, loadGateway: LoadGateway = getGateway): Promise<RefundResult> {
  const reason = requireNote(a.reason);
  const waiverReason = a.waiverReason === null ? null : requireNote(a.waiverReason);
  // Before anything is saved, so a site that can't reach Stripe doesn't leave half a refund behind.
  const gateway = await loadGateway();
  const saved = await db.$transaction(async (tx) => {
    await lockOrder(tx, a.orderId);
    const before = await tx.marketRefund.findUnique({ where: { nonce: a.nonce } });
    if (before) {
      if (before.orderId !== a.orderId || before.amountCents !== a.expectedCents) throw new MarketRuleError("refund_changed", "This form was already used for a different refund. Reload the page.");
      return { id: before.id, resumed: true };
    }
    const order = await tx.marketOrder.findUnique({ where: { id: a.orderId }, select: { simulated: true } });
    if (order) assertSameMode(gateway, order.simulated);
    const { id, plan } = await saveRefund(tx, { ...a, subOrderId: null, reason, waiverReason });
    if (plan.amountCents !== a.expectedCents) throw new MarketRuleError("refund_changed", "The amounts changed since you looked. Check them again.");
    return { id, resumed: false };
  }, TX_OPTIONS);
  return runRefund(gateway, saved.id, { resumed: saved.resumed, by: a.by });
}

/** Sends a refund again that the bank sent back. The same amount, once: the totals and the sellers' shares were booked the first time. */
export async function startRefundAgain(a: Omit<StartRefund, "request"> & { firstId: string }, loadGateway: LoadGateway = getGateway): Promise<RefundResult> {
  const reason = requireNote(a.reason);
  const waiverReason = a.waiverReason === null ? null : requireNote(a.waiverReason);
  const gateway = await loadGateway();
  const saved = await db.$transaction(async (tx) => {
    await lockOrder(tx, a.orderId);
    const before = await tx.marketRefund.findUnique({ where: { nonce: a.nonce }, select: { id: true } });
    if (before) return { id: before.id, resumed: true };
    const payment = await refundablePayment(tx, a.orderId);
    const { first } = await cameBack(tx, a);
    assertSameMode(gateway, first.simulated);
    if (first.paymentId !== payment.id || first.amountCents !== a.expectedCents) throw new MarketRuleError("refund_changed", "The amounts changed since you looked. Check them again.");
    const id = newId("mrf_");
    await tx.marketRefund.create({
      data: {
        id, orderId: a.orderId, paymentId: payment.id, subOrderId: first.subOrderId, amountCents: first.amountCents, shippingCents: first.shippingCents, taxCents: first.taxCents,
        reason, initiatedBy: a.by.actor.id ?? "unknown", nonce: a.nonce, processingWaived: waiverReason !== null, waiverReason, allocation: first.allocation as Prisma.InputJsonValue, simulated: first.simulated,
      },
    });
    await marketAuditTx(tx, "market.refund.started", {
      ...a.by, resource: "MarketRefund", resourceId: id,
      metadata: { orderId: a.orderId, paymentId: payment.id, amountCents: first.amountCents, againFor: first.id, reason: maskText(reason), waiverReason: waiverReason && maskText(waiverReason), simulated: first.simulated },
    });
    return { id, resumed: false };
  }, TX_OPTIONS);
  return runRefund(gateway, saved.id, { resumed: saved.resumed, by: a.by });
}

/**
 * The seller can't send a paid order and cancels it. Only their part is refunded, with its
 * shipping, and the stock goes back on sale. The card fee stays with the seller (R8).
 */
export async function cancelSubOrder(a: { subOrderId: string; sellerId: string; reason: string; by: AuditBy; now?: Date }, loadGateway: LoadGateway = getGateway): Promise<RefundResult> {
  const reason = requireNote(a.reason);
  const now = a.now ?? new Date();
  const nonce = "cancel:" + a.subOrderId;
  const gateway = await loadGateway();
  const saved = await db.$transaction(async (tx) => {
    const head = await tx.marketSubOrder.findFirst({ where: { id: a.subOrderId, sellerId: a.sellerId, order: { paidAt: { not: null } } }, select: { orderId: true, order: { select: { simulated: true } } } });
    if (!head) throw new MarketRuleError("not_found", "That order doesn't exist.", 404);
    assertSameMode(gateway, head.order.simulated);
    const { orderId } = head;
    await lockOrder(tx, orderId);
    const before = await tx.marketRefund.findUnique({ where: { nonce }, select: { id: true } });
    if (before) return { id: before.id, orderId, resumed: true };
    // Part of it may have been refunded in Stripe already, and nobody has said for which seller. The buyer could be paid twice.
    // A review of the whole order has a hold on this part too. One that's only about another seller doesn't stop this one.
    if (await tx.marketPayoutHold.findFirst({ where: { subOrderId: a.subOrderId, reason: "SELLER_REVIEW", releasedAt: null }, select: { id: true } })) {
      throw new MarketRuleError("under_review", "This order is under review, so it can't be canceled yet. Contact support.");
    }
    const part = (await loadParts(tx, orderId)).find((p) => p.id === a.subOrderId)!;
    if (!canMove(part.status, "CANCELED")) throw new MarketRuleError("wrong_status", "Only an order that hasn't shipped can be canceled. Reload the page to see where it is.");
    const { id, plan } = await saveRefund(tx, { orderId, subOrderId: part.id, request: everythingLeft([part]), reason, waiverReason: null, nonce, by: a.by });
    const moved = await tx.marketSubOrder.updateMany({ where: { id: part.id, sellerId: a.sellerId, status: { in: movesInto("CANCELED") } }, data: { status: "CANCELED", canceledAt: now, canceledBy: a.by.actor.id ?? "unknown" } });
    if (moved.count !== 1) throw new MarketRuleError("wrong_status", "This order changed while you were looking. Reload the page.");
    await restoreVariantStock(tx, part.lines.flatMap((l) => (l.variantId ? [{ variantId: l.variantId, quantity: l.quantity }] : [])));
    await marketAuditTx(tx, "market.suborder.canceled", { ...a.by, resource: "MarketSubOrder", resourceId: part.id, metadata: { orderId, sellerId: a.sellerId, from: part.status, to: "CANCELED", refundId: id, amountCents: plan.amountCents, reason: maskText(reason) } });
    await notifyCanceled(tx, { subOrderId: part.id, amountCents: plan.amountCents });
    return { id, orderId, resumed: false };
  }, TX_OPTIONS);
  const result = await runRefund(gateway, saved.id, { resumed: saved.resumed, by: a.by });
  await sendEmails(saved.orderId);
  return result;
}

// ---- Doing it ----

const loadRefund = (id: string) => db.marketRefund.findUniqueOrThrow({ where: { id }, include: { payment: { select: { stripePaymentIntentId: true } } } });
type Refund = Awaited<ReturnType<typeof loadRefund>>;
const partsOf = (r: Pick<Refund, "allocation">): PartShare[] => r.allocation as unknown as PartShare[];
const planOf = (r: Refund): RefundPlan => ({ amountCents: r.amountCents, taxCents: r.taxCents, shippingCents: r.shippingCents, parts: partsOf(r) });
const partIds = (r: Pick<Refund, "allocation">) => partsOf(r).map((p) => p.subOrderId);
const dollars = (cents: number) => "$" + (cents / 100).toFixed(2);
const isCancel = (r: Pick<Refund, "nonce">) => r.nonce.startsWith("cancel:");

const sendEmails = (orderId: string) =>
  sendPendingMarketNotifications({ orderId }).catch((err) => console.error("[market] refund email not sent yet:", orderId, errorKind(err)));

/** Carries on from wherever this refund stopped. Safe to call twice, or twice at once. */
export async function runRefund(gateway: StripeGateway, refundId: string, a: { resumed: boolean; by: PayoutBy }): Promise<RefundResult> {
  let r = await loadRefund(refundId);
  const result = (state: RefundState): RefundResult => ({ refundId, state, failure: r.failure });
  if (r.status === "FAILED" && !a.resumed) return result("failed");
  assertSameMode(gateway, r.simulated);
  if (r.status === "FAILED") {
    // The bank can send it back while we're still taking the money from the seller.
    await resumeReversals(gateway, { refundId: r.id }, a.by);
    return result("failed");
  }
  if (r.status === "PENDING") {
    const answer = await askStripe(gateway, r, a);
    r = await loadRefund(refundId);
    if (answer === "waiting") return result("waiting");
    if (r.status === "FAILED") return result("failed");
    await sendEmails(r.orderId);
  } else if (r.status === "PROCESSING" && a.resumed) {
    await checkOnBank(gateway, r, a.by);
    r = await loadRefund(refundId);
    if (r.status === "FAILED") return result("failed");
  }
  if (r.settledAt) return result("done");
  try {
    if (!(await settle(gateway, r, a.by))) return result("finishing");
  } catch (err) {
    // The buyer has been refunded. What's left can wait for the next run.
    console.error("[market] refund not finished:", r.id, errorKind(err));
    return result("finishing");
  }
  return result("done");
}

const bankStatus = (status: string): "SUCCEEDED" | "PROCESSING" | "FAILED" => (status === "succeeded" ? "SUCCEEDED" : status === "failed" || status === "canceled" ? "FAILED" : "PROCESSING");
export const PAID_ANOTHER_WAY = "Stripe shows another refund on this payment, so this one wasn't sent. Check in Stripe whether the buyer has their money.";
const DID_NOT_REACH = "Stripe couldn't send the money back to the buyer's card.";

const findRefund = (gateway: StripeGateway, r: Refund): Promise<RefundInfo | null> =>
  findInPages((startingAfter) => gateway.listRefunds({ paymentIntentId: r.payment.stripePaymentIntentId!, limit: 100, startingAfter }), (x) => x.metadata.marketRefundId === r.id || x.id === r.stripeRefundId);

async function askStripe(gateway: StripeGateway, r: Refund, a: { resumed: boolean; by: PayoutBy }): Promise<"waiting" | "answered"> {
  let info: RefundInfo | null = null;
  // Stripe forgets idempotency keys after a day, so look before asking again.
  if (a.resumed) {
    try {
      info = await findRefund(gateway, r);
    } catch (err) {
      // Whatever went wrong with looking, it doesn't say the refund wasn't made.
      console.error("[market] couldn't look up a refund:", r.id, errorKind(err));
      return "waiting";
    }
    if (!info && (await openDispute(db, r.orderId))) {
      if (Date.now() - r.createdAt.getTime() < STALE_MS) return "waiting";
      await undo(r, "The buyer's bank opened a dispute before it was sent.", a.by);
      return "answered";
    }
  }
  const firstId = firstIdOf(r.nonce);
  if (!info && firstId) {
    // The first try left the buyer's money with us, so Stripe's own limit wouldn't stop a double refund here.
    let paid: boolean;
    try {
      paid = await buyerMayHaveIt(db, gateway, { firstId, exceptId: r.id, paymentId: r.paymentId, paymentIntentId: r.payment.stripePaymentIntentId! });
    } catch (err) {
      console.error("[market] couldn't look for other refunds:", r.id, errorKind(err));
      return "waiting";
    }
    if (paid) {
      await undo(r, PAID_ANOTHER_WAY, a.by);
      return "answered";
    }
  }
  try {
    info ??= await gateway.createRefund({ paymentIntentId: r.payment.stripePaymentIntentId!, amountCents: r.amountCents, metadata: { marketRefundId: r.id, marketOrderId: r.orderId }, idempotencyKey: idempotencyKeyFor("refund", r.id) });
  } catch (err) {
    console.error("[market] refund not made:", r.id, errorKind(err));
    if (!isRefusal(err)) return "waiting";
    await undo(r, refusalText(err), a.by);
    return "answered";
  }
  if (info.amountCents !== r.amountCents) {
    console.error("[market] Stripe's refund doesn't match ours:", r.id);
    return "waiting";
  }
  if (bankStatus(info.status) === "FAILED") await undo(r, DID_NOT_REACH, a.by, info.id);
  else await book(r, info, a.by);
  return "answered";
}

/** Nothing was refunded, so the running totals go back to what they were. */
async function undo(r: Refund, failure: string, by: PayoutBy, stripeRefundId: string | null = null): Promise<void> {
  await db.$transaction(async (tx) => {
    await lockOrder(tx, r.orderId);
    const done = await tx.marketRefund.updateMany({ where: { id: r.id, status: "PENDING" }, data: { status: "FAILED", failure, stripeRefundId, settledAt: new Date() } });
    if (done.count === 0) return;
    // One that was sent again never added anything to the totals.
    if (!firstIdOf(r.nonce)) await count(tx, r, partsOf(r), -1);
    await marketAuditTx(tx, "market.refund.refused", { ...audited(by), resource: "MarketRefund", resourceId: r.id, metadata: { orderId: r.orderId, amountCents: r.amountCents, failure, stripeRefundId, simulated: r.simulated } });
    if (!isCancel(r)) {
      // An admin who sent it just now sees the answer. When a job or an event finds out, somebody has to be told.
      if (by === "system") await alertAdmins(tx, r.orderId, "A marketplace refund failed", "The refund of " + dollars(r.amountCents) + " didn't go through. " + failure + (firstIdOf(r.nonce) ? " You can send it again from the buyer's case." : " You can send it again from the order page."));
      return;
    }
    // The seller has canceled and the buyer was told. Somebody has to get them their money.
    const reason = "The seller canceled part of this order, but the refund didn't go through. Send it again from this page.";
    await holdForReview(tx, { orderId: r.orderId, subOrderIds: partIds(r), refId: r.id, note: reason, by: "system", now: new Date() });
    await alertAdmins(tx, r.orderId, "A canceled order still needs its refund", reason);
  }, TX_OPTIONS);
}

/**
 * Stripe has it. The ledger, the commission and the statuses all follow in one go. A refund
 * we had marked as failed, because one run was refused while another one's went through, is
 * booked like any other if it still fits, and handed to an admin if it doesn't.
 */
async function book(saved: Refund, info: RefundInfo, by: PayoutBy): Promise<void> {
  await db.$transaction(async (tx) => {
    await lockOrder(tx, saved.orderId);
    const now = await tx.marketRefund.findUniqueOrThrow({ where: { id: saved.id }, select: { status: true, stripeRefundId: true } });
    const late = now.status === "FAILED" && now.stripeRefundId === null;
    if (now.status !== "PENDING" && !late) return;
    const again = firstIdOf(saved.nonce) !== null;
    const r = !late ? saved : again ? await stillUnpaid(tx, saved, info) : await countAgain(tx, saved, info);
    if (!r) return leaveToAdmin(tx, saved, info, by);
    const parts = partsOf(r);
    const status = bankStatus(info.status);
    await tx.marketRefund.update({ where: { id: r.id }, data: { status, stripeRefundId: info.id, failure: null, settledAt: null } });
    await postJournal({ journalId: "refund:" + r.id, simulated: r.simulated, entries: again ? await againEntries(tx, r, info.id) : refundEntries(r.orderId, info.id, planOf(r)) }, { tx, actor: actorOf(by) });
    // By line id, the order "Pay all" locks them in too. Any other order and the two could wait for each other.
    const lines = (again ? [] : parts).flatMap((p) => p.lines).sort((x, y) => (x.lineId < y.lineId ? -1 : 1));
    for (const l of lines) if (l.commissionCents > 0) await reverseLineCommission(tx, { lineId: l.lineId, refundId: r.id, amountCents: l.commissionCents }, actorOf(by));
    if (!again) await moveStatuses(tx, r, by);
    await marketAuditTx(tx, "market.refund.sent", { ...audited(by), resource: "MarketRefund", resourceId: r.id, metadata: { orderId: r.orderId, amountCents: r.amountCents, stripeRefundId: info.id, status, late, simulated: r.simulated } });
    if (late) await correctFailure(tx, r);
    await releaseResentCancels(tx, { orderId: r.orderId, now: new Date() });
    // A canceled order already has its own message, with the amount in it.
    if (!isCancel(r)) await notifyRefunded(tx, { refundId: r.id, orderId: r.orderId, amountCents: r.amountCents, subOrderIds: parts.map((p) => p.subOrderId) });
  }, TX_OPTIONS);
}

/** The totals were put back when it failed, and other refunds may have followed, so its shares are worked out again. Null when it no longer fits. */
async function countAgain(tx: Tx, r: Refund, info: RefundInfo): Promise<Refund | null> {
  const request: RefundRequest = {
    lines: partsOf(r).flatMap((p) => p.lines.map((l) => ({ lineId: l.lineId, cents: l.cents }))),
    shipping: partsOf(r).map((p) => ({ subOrderId: p.subOrderId, cents: p.shippingCents })),
  };
  let plan: RefundPlan;
  try {
    plan = planRefund(await loadParts(tx, r.orderId), request);
  } catch (err) {
    if (err instanceof MarketRuleError) return null;
    throw err;
  }
  if (plan.amountCents !== info.amountCents) return null;
  await count(tx, { paymentId: r.paymentId, amountCents: plan.amountCents }, plan.parts, 1);
  const shares = { taxCents: plan.taxCents, shippingCents: plan.shippingCents };
  await tx.marketRefund.update({ where: { id: r.id }, data: { ...shares, allocation: plan.parts as unknown as Prisma.InputJsonValue } });
  return { ...r, ...shares, allocation: plan.parts as unknown as Prisma.JsonValue };
}

/** A late one is only good news when no other try reached the buyer and nobody has settled the case another way. */
async function stillUnpaid(tx: Tx, r: Refund, info: RefundInfo): Promise<Refund | null> {
  const others = (await triesOf(tx, firstIdOf(r.nonce)!)).filter((t) => t.id !== r.id);
  const closed = await tx.marketCaseDecision.findFirst({ where: { refundNonce: r.nonce, case: { status: "RESOLVED" } }, select: { id: true } });
  return info.amountCents !== r.amountCents || closed || others.some((t) => t.status !== "FAILED") ? null : r;
}

/** The buyer has money we can't account for. Saving Stripe's id keeps this to one note. */
async function leaveToAdmin(tx: Tx, r: Refund, info: RefundInfo, by: PayoutBy): Promise<void> {
  await tx.marketRefund.update({ where: { id: r.id }, data: { stripeRefundId: info.id } });
  const reason = "Stripe made a refund of " + dollars(info.amountCents) + " that we had marked as failed (" + info.id + "). It's more than is left to refund on this order, so it isn't in our ledger. Check it in Stripe.";
  await holdForReview(tx, { orderId: r.orderId, subOrderIds: partIds(r), refId: info.id, note: reason, by: "system", now: new Date() });
  await marketAuditTx(tx, "market.refund.unbooked", { ...audited(by), resource: "MarketRefund", resourceId: r.id, metadata: { orderId: r.orderId, amountCents: info.amountCents, stripeRefundId: info.id, simulated: r.simulated } });
  await alertAdmins(tx, r.orderId, "A marketplace refund needs sorting out", reason);
}

/** Admins were told to send it again. That would pay the buyer twice. */
async function correctFailure(tx: Tx, r: Refund): Promise<void> {
  const holds = await tx.marketPayoutHold.findMany({ where: { subOrder: { orderId: r.orderId }, reason: "SELLER_REVIEW", refId: r.id, releasedAt: null }, select: { id: true } });
  for (const h of holds) await releasePayoutHold(tx, { holdId: h.id, note: "The refund went through after all.", by: "system", now: new Date() });
  await alertAdmins(tx, r.orderId, "A marketplace refund went through after all", "We told you the refund of " + dollars(r.amountCents) + " had failed, but Stripe did send it. Don't send it again.");
}

async function moveStatuses(tx: Tx, r: Refund, by: PayoutBy): Promise<void> {
  for (const p of partsOf(r).filter(refundsAll)) {
    const { status } = await tx.marketSubOrder.findUniqueOrThrow({ where: { id: p.subOrderId }, select: { status: true } });
    // One that was canceled stays canceled.
    if (!canMove(status, "REFUNDED")) continue;
    await tx.marketSubOrder.update({ where: { id: p.subOrderId }, data: { status: "REFUNDED" } });
    await marketAuditTx(tx, "market.suborder.refunded", { ...audited(by), resource: "MarketSubOrder", resourceId: p.subOrderId, metadata: { orderId: r.orderId, sellerId: p.sellerId, from: status, to: "REFUNDED", refundId: r.id } });
  }
  const all = (await loadParts(tx, r.orderId)).every((p) => shippingLeft(p) === 0 && p.lines.every((l) => lineLeft(l) === 0));
  // An order that ended before it was paid keeps saying so until everything is back.
  await tx.marketOrder.updateMany({ where: { id: r.orderId, ...(all ? {} : { paidAt: { not: null } }) }, data: { status: all ? "REFUNDED" : "PARTIALLY_REFUNDED" } });
}

/** The waiver, then what has to come back from the sellers. False when something isn't clear yet. */
async function settle(gateway: StripeGateway, r: Refund, by: PayoutBy): Promise<boolean> {
  let waived: Waived[] = [];
  if (r.processingWaived) {
    if ((await settleProcessingFee(gateway, r.paymentId)) === "pending") return false;
    waived = await waive(r, by);
  }
  let clear = true;
  for (const p of partsOf(r)) {
    const before = await settledBefore(db, r, p.subOrderId);
    const cents = Math.max(0, p.sellerCents - before.coveredCents - (waived.find((w) => w.subOrderId === p.subOrderId)?.cents ?? 0));
    if (!(await takeBack(gateway, { refundId: r.id, orderId: r.orderId, subOrderId: p.subOrderId, refundCents: cents }, by))) clear = false;
  }
  if (clear) await db.marketRefund.updateMany({ where: { id: r.id, settledAt: null }, data: { settledAt: new Date() } });
  return clear;
}

interface Waived {
  subOrderId: string;
  sellerId: string;
  cents: number;
}

async function waive(r: Refund, by: PayoutBy): Promise<Waived[]> {
  return db.$transaction(async (tx) => {
    await lockOrder(tx, r.orderId);
    const lines = new Map((await loadParts(tx, r.orderId)).map((p: Part) => [p.id, p.lines]));
    const waived: Waived[] = [];
    for (const p of partsOf(r)) {
      const { feeWaived } = await settledBefore(tx, r, p.subOrderId);
      waived.push({ subOrderId: p.subOrderId, sellerId: p.sellerId, cents: feeWaived ? 0 : cardFeeShare(p, lines.get(p.subOrderId) ?? []) ?? 0 });
    }
    const total = waived.reduce((n, w) => n + w.cents, 0);
    const { count: first } = await tx.marketRefund.updateMany({ where: { id: r.id, waivedCents: null }, data: { waivedCents: total } });
    if (first === 0) return waived;
    if (total > 0) await postJournal({ journalId: "refund:" + r.id + ":waiver", simulated: r.simulated, entries: waiverEntries(r.orderId, waived) }, { tx, actor: actorOf(by) });
    await marketAuditTx(tx, "market.refund.processing_waived", { ...audited(by), resource: "MarketRefund", resourceId: r.id, metadata: { orderId: r.orderId, waivedCents: total, reason: r.waiverReason && maskText(r.waiverReason), approvedBy: r.initiatedBy, simulated: r.simulated } });
    return waived;
  }, TX_OPTIONS);
}

// ---- What the bank says later ----

async function checkOnBank(gateway: StripeGateway, r: Refund, by: PayoutBy): Promise<void> {
  const info = await findRefund(gateway, r);
  const status = info && bankStatus(info.status);
  if (status === "SUCCEEDED") await db.marketRefund.updateMany({ where: { id: r.id, status: "PROCESSING" }, data: { status } });
  else if (status === "FAILED") await refundBounced(r.id, by);
}

/**
 * The bank sent a refund back after Stripe had taken it. An admin has to decide what
 * happens next, so the ledger stays as it is and nothing more is taken from the seller.
 * One that leaveToAdmin() took is FAILED already, but still says why it was first refused.
 */
export async function refundBounced(refundId: string, by: PayoutBy): Promise<void> {
  const r = await db.marketRefund.findUniqueOrThrow({ where: { id: refundId } });
  await db.$transaction(async (tx) => {
    await lockOrder(tx, r.orderId);
    const failed = { status: "FAILED" as const, failure: DID_NOT_REACH };
    const booked = await tx.marketRefund.updateMany({ where: { id: r.id, status: { in: ["PROCESSING", "SUCCEEDED"] } }, data: failed });
    const leftToAdmin = booked.count === 0 && (await tx.marketRefund.updateMany({ where: { id: r.id, status: "FAILED", stripeRefundId: { not: null }, failure: { not: DID_NOT_REACH } }, data: failed })).count > 0;
    if (booked.count === 0 && !leftToAdmin) return;
    await tx.marketRefund.updateMany({ where: { id: r.id, settledAt: null }, data: { settledAt: new Date() } });
    const reason = "A refund of " + dollars(r.amountCents) + " didn't reach the buyer (" + r.stripeRefundId + "). Check it in Stripe.";
    // The first note about it has a hold under Stripe's id already, and this one needs its own.
    const refId = (r.stripeRefundId ?? r.id) + (leftToAdmin ? ":bounced" : "");
    const isNew = await holdForReview(tx, { orderId: r.orderId, subOrderIds: partIds(r), refId, note: reason, by: "system", now: new Date() });
    await marketAuditTx(tx, "market.refund.failed", { ...audited(by), resource: "MarketRefund", resourceId: r.id, metadata: { orderId: r.orderId, stripeRefundId: r.stripeRefundId, amountCents: r.amountCents, simulated: r.simulated } });
    if (isNew) await alertAdmins(tx, r.orderId, "A marketplace refund failed", reason);
  }, TX_OPTIONS);
}

/** Our refund for one of Stripe's, by the id we put on it or the one it was given. */
export async function ourRefund(paymentId: string, refund: { id: string; metadata?: Record<string, string> | null }) {
  const mine = refund.metadata?.marketRefundId;
  return db.marketRefund.findFirst({ where: { paymentId, OR: [{ stripeRefundId: refund.id }, ...(mine ? [{ id: mine }] : [])] } });
}

/** Refunds we marked as failed without an id from Stripe. If Stripe did make one, it's booked now. */
export async function recoverRefunds(gateway: StripeGateway, payment: { id: string; stripePaymentIntentId: string | null }): Promise<void> {
  if (!payment.stripePaymentIntentId) return;
  for (const { id } of await db.marketRefund.findMany({ where: { paymentId: payment.id, status: "FAILED", stripeRefundId: null }, orderBy: { createdAt: "asc" }, select: { id: true } })) {
    const r = await loadRefund(id);
    const info = await findRefund(gateway, r);
    if (!info || bankStatus(info.status) === "FAILED") continue;
    await book(r, info, "system");
    await runRefund(gateway, id, { resumed: true, by: "system" });
    await sendEmails(r.orderId);
  }
}

type OutsidePayment = { id: string; orderId: string; stripeChargeId: string | null };
const outsideRef = (p: OutsidePayment) => (p.stripeChargeId ?? p.id) + ":";
/** For the hold about refunds made outside. It carries everything made so far (see OutsideRefunds), so we know later how much an admin has looked at. */
export const outsideRefId = (p: OutsidePayment, cents: number): string => outsideRef(p) + cents;

/** The most that was refunded outside and already put in front of an admin, whether or not they're done with it. Call lockOrder() first. */
export async function flaggedOutsideCents(tx: Tx, p: OutsidePayment): Promise<number> {
  const holds = await tx.marketPayoutHold.findMany({ where: { subOrder: { orderId: p.orderId }, reason: "SELLER_REVIEW", refId: { startsWith: outsideRef(p) } }, select: { refId: true } });
  return holds.reduce((most, h) => Math.max(most, Number(h.refId.slice(outsideRef(p).length)) || 0), 0);
}

export interface OutsideRefunds {
  /** What the buyer has from them now. */
  cents: number;
  /** All that were ever made, with the ones that failed. It only goes up, so a refund that replaces a failed one is news. */
  madeCents: number;
}

/**
 * How much of a payment was refunded by somebody other than us. `reportedCents` is what
 * the event says was refunded in all. Stripe's own list is read too, so a refund we started is
 * known by our id even when its event gets here before our own record of it is finished.
 */
export async function outsideRefunds(gateway: StripeGateway, payment: { id: string; stripePaymentIntentId: string | null }, reportedCents: number): Promise<OutsideRefunds> {
  if (!payment.stripePaymentIntentId) return { cents: reportedCents, madeCents: reportedCents };
  let [ours, theirs, made] = [0, 0, 0];
  await findInPages((startingAfter) => gateway.listRefunds({ paymentIntentId: payment.stripePaymentIntentId!, limit: 100, startingAfter }).then(async (page) => {
    for (const x of page.data) {
      // Ours count even when they failed later: the event may be from before that.
      if (await ourRefund(payment.id, x)) {
        ours += x.amountCents;
        continue;
      }
      made += x.amountCents;
      if (bankStatus(x.status) !== "FAILED") theirs += x.amountCents;
    }
    return page;
  }), () => false);
  const cents = Math.max(theirs, reportedCents - ours);
  return { cents, madeCents: Math.max(made, cents) };
}

/** Refunds that still have something to do, for the daily run. */
export const unfinishedRefunds = (limit: number) =>
  db.marketRefund.findMany({ where: { OR: [{ settledAt: null }, { status: "PROCESSING" }] }, orderBy: { createdAt: "asc" }, take: limit, select: { id: true, simulated: true } });
