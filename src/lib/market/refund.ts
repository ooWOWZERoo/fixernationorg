// Refunds. Every rule is here and the routes only call it. A refund is saved before
// Stripe is asked, and each later step leaves its mark (the ledger, the waiver, what was
// taken back from the seller), so one that was cut off carries on where it stopped.
// The marketplace switches aren't looked at: a buyer who paid can always be refunded.
import type { MarketRefund, Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { marketAuditTx, type AuditBy } from "./audit-row";
import { collectedCents, collectedPart, partOfPayment } from "./booking-core";
import { commissionJournalId, reverseLineCommission } from "./commission";
import { reopenAfterBounce } from "./case-reopen";
import { chargebackRefusal, findOpenChargeback, lostWhileCanceled } from "./chargeback-check";
import { errorKind, isRefusal, refusalText } from "./connect-errors";
import { MarketRuleError } from "./errors";
import { canMove, movesInto } from "./fulfilment-core";
import { getGateway, type StripeGateway } from "./gateway";
import { idempotencyKeyFor } from "./gateway/guards";
import type { RefundInfo } from "./gateway/types";
import { holdForReview, releasePayoutHold, releaseResentCancels, requireNote } from "./holds";
import { postJournal } from "./ledger";
import { restoreVariantStock } from "./listing-stock";
import { GOODS_PART, lockOrder } from "./order-changes";
import { alertAdmins, notifyCanceled, notifyRefunded, sendPendingMarketNotifications } from "./order-notify";
import { auditRefusals, refuseOwnOrder } from "./party";
import { settleProcessingFee } from "./processing-fee";
import { cardFeeShare, everythingLeft, planRefund, planReversals, refundEntries, refundsAll, shippingLeft, lineLeft, waiverEntries, type PartShare, type RefundPlan, type RefundRequest } from "./refund-core";
import { againEntries, buyerMayHaveIt, firstIdOf, settledBefore, triesOf } from "./refund-again";
import { caseRefunds, decisionNonceOf, ofDecision, refundProgress, restNonce } from "./refund-pieces";
import { splitWaiver } from "./refund-waiver";
import { reserveCovers } from "./reserve-core";
import { resumeReversals, takeBack } from "./reversals";
import { closeBalancePayment } from "./reservations";
import { STALE_MS, TX_OPTIONS, actorOf, assertSameMode, audited, findInPages, newId, owedOn, type PayoutBy } from "./transfers";

type Tx = Prisma.TransactionClient;
type LoadGateway = () => Promise<StripeGateway>;

const PART_INCLUDE = { seller: { select: { displayName: true } }, lines: { orderBy: { id: "asc" } } } satisfies Prisma.MarketSubOrderInclude;
const isService = (parts: { lines: { type: string }[] }[]) => parts.some((p) => p.lines.some((l) => l.type === "SERVICE"));

/** A booking counts as what was paid of it, so a deposit is refunded with the share of our fee that it earned. */
async function loadParts(tx: Tx, orderId: string) {
  const parts = await tx.marketSubOrder.findMany({ where: { orderId }, orderBy: { id: "asc" }, include: PART_INCLUDE });
  if (!isService(parts)) return parts;
  const paid = collectedCents(await tx.marketPayment.findMany({ where: { orderId }, select: { status: true, amountCents: true } }));
  return parts.map((p) => collectedPart(p, paid));
}
type Part = Awaited<ReturnType<typeof loadParts>>[number];

/**
 * The payments to refund from, the newest first, or a refusal that says why there can't be a refund now. Only a booking
 * has two: its deposit and its balance. Call lockOrder() first when it matters.
 */
async function refundablePayments(tx: Tx, orderId: string) {
  const order = await tx.marketOrder.findUnique({ where: { id: orderId }, select: { simulated: true, payments: { where: { status: { in: ["PAID", "OPEN"] } } } } });
  if (!order) throw new MarketRuleError("not_found", "That order doesn't exist.", 404);
  const paid = order.payments.filter((p) => p.status === "PAID");
  if (paid.length === 0 || paid.some((p) => !p.stripePaymentIntentId)) throw new MarketRuleError("not_paid", "This order has no recorded payment, so there's nothing to refund.");
  const one = (kind: string) => paid.filter((p) => p.kind === kind).length === 1;
  if (paid.length > 1 && !(paid.length === 2 && one("DEPOSIT") && one("BALANCE"))) throw new MarketRuleError("two_payments", "This order was paid more than once. Sort it out in Stripe first.");
  if (await tx.marketRefund.findFirst({ where: { orderId, status: "PENDING" }, select: { id: true } })) {
    throw new MarketRuleError("refund_running", "Another refund on this order isn't finished yet. Wait for that one first.");
  }
  return { simulated: order.simulated, balanceOpen: order.payments.some((p) => p.status === "OPEN"), payments: paid.sort((a, b) => Number(b.kind === "BALANCE") - Number(a.kind === "BALANCE")) };
}

/** While the buyer's bank only asks about a payment, all that's left of it can be refunded, and nothing less. A real dispute stops every refund. */
async function checkDispute(tx: Tx, orderId: string, isFull: boolean): Promise<void> {
  const check = chargebackRefusal(await findOpenChargeback(tx, orderId), isFull);
  if (!check.ok) throw new MarketRuleError(check.code, check.message);
}
/** Whether refunding this much leaves the buyer with nothing more to get back. A booking counts both its payments. */
const leavesNothing = (payments: { totalCents: number; refundedCents: number }[], cents: number) => payments.reduce((n, p) => n + p.totalCents - p.refundedCents, 0) - cents <= 0;

/** The order's parts as one of its payments sees them. The same as loadParts() unless it's a booking. */
async function partsOfPayment(tx: Tx, orderId: string, paymentId: string): Promise<Part[]> {
  const parts = await tx.marketSubOrder.findMany({ where: { orderId }, orderBy: { id: "asc" }, include: PART_INCLUDE });
  if (!isService(parts)) return parts;
  const payments = await tx.marketPayment.findMany({ where: { orderId, status: "PAID" } });
  const payment = payments.find((p) => p.id === paymentId);
  if (!payment) throw new MarketRuleError("not_paid", "This payment isn't recorded, so it can't be refunded.");
  const first = await tx.marketLedgerEntry.findFirst({ where: { journalId: commissionJournalId(parts[0].lines[0].id), account: "COMMISSION_PAYABLE" }, select: { amountCents: true } });
  return parts.map((p) => partOfPayment(p, payments, payment, 0 - (first?.amountCents ?? 0)));
}

interface Piece {
  payment: { id: string; totalCents: number; refundedCents: number };
  parts: Part[];
  plan: RefundPlan;
}

/** Splits a refund over the payments it has to come from, the newest first. Stripe refunds one charge at a time. */
async function planPieces(tx: Tx, orderId: string, payments: Piece["payment"][], request: RefundRequest): Promise<Piece[]> {
  if (payments.length === 1) {
    const parts = await partsOfPayment(tx, orderId, payments[0].id);
    return [{ payment: payments[0], parts, plan: planRefund(parts, request) }];
  }
  // A check of the whole request first: what isn't on the order, and more than was paid, are refused here.
  planRefund(await loadParts(tx, orderId), request);
  let wanted = request.lines.reduce((n, l) => n + l.cents, 0);
  const pieces: Piece[] = [];
  for (const payment of payments) {
    const parts = await partsOfPayment(tx, orderId, payment.id);
    const [line] = parts[0].lines;
    const cents = Math.min(wanted, lineLeft(line));
    if (cents <= 0) continue;
    wanted -= cents;
    pieces.push({ payment, parts, plan: planRefund(parts, { lines: [{ lineId: line.id, cents }], shipping: [] }) });
  }
  return pieces;
}

const sum = (pieces: Piece[], pick: (p: RefundPlan) => number): number => pieces.reduce((n, p) => n + pick(p.plan), 0);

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

/** `newDebtCents` is what the refund adds to what the seller owes. Nothing, when it's in the ledger already. `creditCents` is what the seller gets of a waived card fee, when that isn't all of it. */
async function previewPart(tx: Tx, part: Part, a: { sellerCents: number; newDebtCents: number; cardFeeCents: number | null; waive: boolean; creditCents?: number }): Promise<PartPreview> {
  const waived = a.waive ? a.creditCents ?? a.cardFeeCents ?? 0 : 0;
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
    const { payments } = await refundablePayments(tx, a.orderId);
    const pieces = await planPieces(tx, a.orderId, payments, a.request);
    await checkDispute(tx, a.orderId, leavesNothing(payments, sum(pieces, (p) => p.amountCents)));
    const rows: PartPreview[] = [];
    for (const subOrderId of new Set(pieces.flatMap((p) => p.plan.parts.map((s) => s.subOrderId)))) {
      const own = pieces.flatMap((p) => p.plan.parts.filter((s) => s.subOrderId === subOrderId).map((share) => ({ share, part: p.parts.find((x) => x.id === subOrderId)! })));
      const sellerCents = own.reduce((n, o) => n + o.share.sellerCents, 0);
      rows.push(await previewPart(tx, own[0].part, { sellerCents, newDebtCents: sellerCents, cardFeeCents: nullableSum(own.map((o) => cardFeeShare(o.share, o.part.lines))), waive: a.waive }));
    }
    const cardFee = nullableSum(rows.map((r) => r.cardFeeCents));
    return {
      amountCents: sum(pieces, (p) => p.amountCents), taxCents: sum(pieces, (p) => p.taxCents), shippingCents: sum(pieces, (p) => p.shippingCents),
      feeCents: sum(pieces, (p) => p.parts.reduce((n, s) => n + s.feeCents, 0)),
      discountCents: sum(pieces, (p) => p.parts.reduce((n, s) => n + s.discountCents, 0)),
      commissionCents: sum(pieces, (p) => p.parts.reduce((n, s) => n + s.lines.reduce((m, l) => m + l.commissionCents, 0), 0)),
      sellerCardFeeCents: a.waive ? 0 : cardFee, ourCardFeeCents: a.waive ? cardFee : 0,
      parts: rows,
    };
  }, TX_OPTIONS);
}

/** The same for a refund that came back and is sent again. What the seller already covered isn't asked for twice. */
export async function previewRefundAgain(a: { orderId: string; firstId: string; waive: boolean }): Promise<RefundPreview> {
  return db.$transaction(async (tx) => {
    const { payments } = await refundablePayments(tx, a.orderId);
    const { first } = await cameBack(tx, a);
    await checkDispute(tx, a.orderId, leavesNothing(payments, 0));
    const parts = await partsOfPayment(tx, a.orderId, first.paymentId);
    const rows: PartPreview[] = [];
    for (const s of partsOf(first)) {
      const part = parts.find((p) => p.id === s.subOrderId)!;
      const before = await settledBefore(tx, { id: null, nonce: "again:" + a.firstId }, part.id);
      const cardFeeCents = before.feeWaived ? 0 : cardFeeShare(s, part.lines);
      const creditCents = a.waive ? await creditAgain(tx, first, part.id, cardFeeCents) : 0;
      rows.push(await previewPart(tx, part, { sellerCents: Math.max(0, s.sellerCents - before.coveredCents), newDebtCents: 0, cardFeeCents, waive: a.waive, creditCents }));
    }
    const cardFee = nullableSum(rows.map((r) => r.cardFeeCents));
    return {
      amountCents: first.amountCents, taxCents: first.taxCents, shippingCents: first.shippingCents, feeCents: 0, discountCents: 0, commissionCents: 0,
      sellerCardFeeCents: a.waive ? 0 : cardFee, ourCardFeeCents: a.waive ? cardFee : 0, parts: rows,
    };
  }, TX_OPTIONS);
}

const FEE_TAKEN = "The seller already paid this fee out of another payout, so it can't be taken over here.";

/** What the seller would get if we took over the card fee of a refund that came back, or a refusal when they couldn't be paid it. */
async function creditAgain(tx: Tx, first: MarketRefund, subOrderId: string, cardFeeCents: number | null): Promise<number> {
  const { creditCents, tooMuchCents } = await splitWaiver(tx, first, subOrderId, cardFeeCents ?? 0);
  if (tooMuchCents > 0) throw new MarketRuleError("fee_already_taken", FEE_TAKEN);
  return creditCents;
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

const BALANCE_OPEN = "The buyer has the payment page for their balance open. Try again in a minute.";

interface NewRefund {
  orderId: string;
  subOrderId: string | null;
  request: RefundRequest;
  /** Kept on the refund. The audit entries have only its id, because people type addresses here. The same goes for the waiver. */
  reason: string;
  waiverReason: string | null;
  nonce: string;
  by: AuditBy;
}

/** For the second charge of a booking. The forms can't send a colon, so it never clashes with one of theirs. */
const nonces = (nonce: string) => [nonce, nonce + ":2"];

/**
 * Counts the amounts as refunded straight away, so a second refund can't give the same money back. A booking paid in two
 * goes needs a refund for each charge. They are saved together. Call lockOrder() first.
 */
async function saveRefund(tx: Tx, a: NewRefund): Promise<{ ids: string[]; amountCents: number }> {
  const { payments, simulated, balanceOpen } = await refundablePayments(tx, a.orderId);
  if (balanceOpen) throw new MarketRuleError("balance_open", BALANCE_OPEN);
  const pieces = await planPieces(tx, a.orderId, payments, a.request);
  await checkDispute(tx, a.orderId, leavesNothing(payments, sum(pieces, (p) => p.amountCents)));
  if (sum(pieces, (p) => p.amountCents) <= 0) throw new MarketRuleError("nothing_to_refund", "There's nothing to refund. Enter an amount above zero.", 400);
  const ids: string[] = [];
  for (const [i, { payment, plan }] of pieces.entries()) {
    ids.push(await savePiece(tx, a, { payment, plan, nonce: nonces(a.nonce)[i], simulated }));
  }
  return { ids, amountCents: sum(pieces, (p) => p.amountCents) };
}

async function savePiece(tx: Tx, a: Omit<NewRefund, "request" | "nonce">, { payment, plan, nonce, simulated }: Pick<Piece, "payment" | "plan"> & { nonce: string; simulated: boolean }): Promise<string> {
  if (plan.amountCents > payment.totalCents - payment.refundedCents) throw new MarketRuleError("refund_too_much", "That's more than is left of this payment.", 400);
  const id = newId("mrf_");
  await tx.marketRefund.create({
    data: {
      id, orderId: a.orderId, paymentId: payment.id, subOrderId: a.subOrderId ?? (plan.parts.length === 1 ? plan.parts[0].subOrderId : null),
      amountCents: plan.amountCents, shippingCents: plan.shippingCents, taxCents: plan.taxCents, reason: a.reason, initiatedBy: a.by.actor.id ?? "unknown", nonce,
      processingWaived: a.waiverReason !== null, waiverReason: a.waiverReason, allocation: plan.parts as unknown as Prisma.InputJsonValue, simulated,
    },
  });
  await count(tx, { paymentId: payment.id, amountCents: plan.amountCents }, plan.parts, 1);
  await marketAuditTx(tx, "market.refund.started", {
    ...a.by, resource: "MarketRefund", resourceId: id,
    metadata: { orderId: a.orderId, paymentId: payment.id, amountCents: plan.amountCents, taxCents: plan.taxCents, shippingCents: plan.shippingCents, parts: plan.parts, feeOnUs: a.waiverReason !== null, simulated },
  });
  return id;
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

/** One answer for a refund that took two. When only one of them went through, it says so. */
function worst(results: RefundResult[]): RefundResult {
  const found = (["failed", "waiting", "finishing"] as const).flatMap((state) => results.filter((r) => r.state === state))[0] ?? results[0];
  if (found.state !== "failed" || results.every((r) => r.state === "failed")) return found;
  return { ...found, failure: "The buyer paid this booking in two goes, and only one of the two was refunded. " + (found.failure ?? "") + " Check what's left and send that again." };
}

/** A refund a Super Admin decided on. The route checks that it is one. Nobody refunds an order they bought or sold. */
export const startRefund = (a: StartRefund, loadGateway: LoadGateway = getGateway): Promise<RefundResult> => auditRefusals(a.by, () => sendNew(a, loadGateway));

async function sendNew(a: StartRefund, loadGateway: LoadGateway): Promise<RefundResult> {
  const reason = requireNote(a.reason);
  const waiverReason = a.waiverReason === null ? null : requireNote(a.waiverReason);
  // Closing the buyer's payment page is already a change, so this is asked before it, and again under the lock.
  await refuseOwnOrder(db, a.by, a.orderId, "refund");
  // Before anything is saved, so a site that can't reach Stripe doesn't leave half a refund behind.
  const gateway = await loadGateway();
  // A buyer mustn't be able to pay the rest of a booking while we're giving it back.
  await closeBalancePayment(a.orderId, "refund_started", { loadGateway: async () => gateway, by: a.by });
  const saved = await db.$transaction(async (tx) => {
    await lockOrder(tx, a.orderId);
    await refuseOwnOrder(tx, a.by, a.orderId, "refund");
    const before = await tx.marketRefund.findMany({ where: { nonce: { in: nonces(a.nonce) } }, orderBy: { nonce: "asc" } });
    if (before.length > 0) {
      if (before.some((b) => b.orderId !== a.orderId) || before.reduce((n, b) => n + b.amountCents, 0) !== a.expectedCents) throw new MarketRuleError("refund_changed", "This form was already used for a different refund. Reload the page.");
      return { ids: before.map((b) => b.id), resumed: true };
    }
    const order = await tx.marketOrder.findUnique({ where: { id: a.orderId }, select: { simulated: true } });
    if (order) assertSameMode(gateway, order.simulated);
    const { ids, amountCents } = await saveRefund(tx, { ...a, subOrderId: null, reason, waiverReason });
    if (amountCents !== a.expectedCents) throw new MarketRuleError("refund_changed", "The amounts changed since you looked. Check them again.");
    return { ids, resumed: false };
  }, TX_OPTIONS);
  const results: RefundResult[] = [];
  for (const id of saved.ids) results.push(await runRefund(gateway, id, { resumed: saved.resumed, by: a.by }));
  return worst(results);
}

/** Sends a refund again that the bank sent back. The same amount, once: the totals and the sellers' shares were booked the first time. */
export const startRefundAgain = (a: RefundAgain, loadGateway: LoadGateway = getGateway): Promise<RefundResult> => auditRefusals(a.by, () => sendAgain(a, loadGateway));

type RefundAgain = Omit<StartRefund, "request"> & { firstId: string };

async function sendAgain(a: RefundAgain, loadGateway: LoadGateway): Promise<RefundResult> {
  const reason = requireNote(a.reason);
  const waiverReason = a.waiverReason === null ? null : requireNote(a.waiverReason);
  await refuseOwnOrder(db, a.by, a.orderId, "refund_again");
  const gateway = await loadGateway();
  await closeBalancePayment(a.orderId, "refund_started", { loadGateway: async () => gateway, by: a.by });
  const saved = await db.$transaction(async (tx) => {
    await lockOrder(tx, a.orderId);
    await refuseOwnOrder(tx, a.by, a.orderId, "refund_again");
    const before = await tx.marketRefund.findUnique({ where: { nonce: a.nonce }, select: { id: true } });
    if (before) return { id: before.id, resumed: true };
    const { payments, balanceOpen } = await refundablePayments(tx, a.orderId);
    if (balanceOpen) throw new MarketRuleError("balance_open", BALANCE_OPEN);
    const { first } = await cameBack(tx, a);
    // The totals still count the one that came back.
    await checkDispute(tx, a.orderId, leavesNothing(payments, 0));
    assertSameMode(gateway, first.simulated);
    if (!payments.some((p) => p.id === first.paymentId) || first.amountCents !== a.expectedCents) throw new MarketRuleError("refund_changed", "The amounts changed since you looked. Check them again.");
    if (waiverReason !== null) {
      const parts = await partsOfPayment(tx, a.orderId, first.paymentId);
      for (const s of partsOf(first)) {
        const { feeWaived } = await settledBefore(tx, { id: null, nonce: "again:" + a.firstId }, s.subOrderId);
        if (!feeWaived) await creditAgain(tx, first, s.subOrderId, cardFeeShare(s, parts.find((p) => p.id === s.subOrderId)!.lines));
      }
    }
    return { id: await saveAgain(tx, first, { ...a, reason, waiverReason }), resumed: false };
  }, TX_OPTIONS);
  return runRefund(gateway, saved.id, { resumed: saved.resumed, by: a.by });
}

/** A Super Admin carries on with a refund that was cut off. The route checks that it is one. */
export const finishRefund = (a: { orderId: string; refundId: string; by: AuditBy }, loadGateway: LoadGateway = getGateway): Promise<RefundResult> =>
  auditRefusals(a.by, async () => {
    if (!(await db.marketRefund.findFirst({ where: { id: a.refundId, orderId: a.orderId }, select: { id: true } }))) throw new MarketRuleError("not_found", "That refund doesn't exist.", 404);
    await refuseOwnOrder(db, a.by, a.orderId, "refund_finish");
    return runRefund(await loadGateway(), a.refundId, { resumed: true, by: a.by });
  });

async function saveAgain(tx: Tx, first: MarketRefund, a: { nonce: string; reason: string; waiverReason: string | null; by: AuditBy }): Promise<string> {
  const id = newId("mrf_");
  await tx.marketRefund.create({
    data: {
      id, orderId: first.orderId, paymentId: first.paymentId, subOrderId: first.subOrderId, amountCents: first.amountCents, shippingCents: first.shippingCents, taxCents: first.taxCents,
      reason: a.reason, initiatedBy: a.by.actor.id ?? "unknown", nonce: a.nonce, processingWaived: a.waiverReason !== null, waiverReason: a.waiverReason, allocation: first.allocation as Prisma.InputJsonValue, simulated: first.simulated,
    },
  });
  await marketAuditTx(tx, "market.refund.started", {
    ...a.by, resource: "MarketRefund", resourceId: id,
    metadata: { orderId: first.orderId, paymentId: first.paymentId, amountCents: first.amountCents, againFor: first.id, feeOnUs: a.waiverReason !== null, simulated: first.simulated },
  });
  return id;
}

/**
 * Sends what didn't get to the buyer of a case decision's refund. Only the charges whose refund failed are asked again,
 * under the terms that were approved. Two people at once make the same refund, and one that Stripe made after all is
 * found first. `check` is asked under the order's lock, before anything is saved.
 */
export async function sendRest(gateway: StripeGateway, a: { orderId: string; decisionNonce: string; approvedCents: number | null; by: AuditBy; check: (tx: Tx) => Promise<void> }): Promise<void> {
  await closeBalancePayment(a.orderId, "refund_started", { loadGateway: async () => gateway, by: a.by });
  const read = async (tx: Tx) => {
    const all = await caseRefunds(tx, a.orderId);
    const rows = ofDecision(all, a.decisionNonce);
    return { rows, ...refundProgress(rows, all.booked, a.approvedCents) };
  };
  const failed = (await read(db)).unsent.map((u) => u.refund.paymentId);
  for (const payment of await db.marketPayment.findMany({ where: { id: { in: failed } }, select: { id: true, stripePaymentIntentId: true } })) await recoverRefunds(gateway, payment);
  // One that has Stripe's id was taken once, or didn't fit when it turned up. Stripe has to agree that it failed.
  for (const { id } of (await read(db)).rows.filter((r) => r.status === "FAILED" && r.stripeRefundId !== null)) {
    const info = await findRefund(gateway, await loadRefund(id));
    if (info && bankStatus(info.status) !== "FAILED") throw new MarketRuleError("paid_another_way", PAID_ANOTHER_WAY);
  }
  const saved = await db.$transaction(async (tx) => {
    await lockOrder(tx, a.orderId);
    const now = await read(tx);
    // Somebody else was first. Theirs is carried on with, and never sent a second time.
    if (now.state !== "part") return now.pieces.filter((r) => r.status !== "FAILED" && r.settledAt === null).map((r) => ({ id: r.id, resumed: true }));
    await a.check(tx);
    const { payments, simulated, balanceOpen } = await refundablePayments(tx, a.orderId);
    assertSameMode(gateway, simulated);
    if (balanceOpen) throw new MarketRuleError("balance_open", BALANCE_OPEN);
    // One that came back is still in the totals. One that Stripe refused isn't.
    await checkDispute(tx, a.orderId, leavesNothing(payments, now.unsent.reduce((n, u) => (u.bookedId ? n : n + u.refund.amountCents), 0)));
    const ids: { id: string; resumed: boolean }[] = [];
    for (const { refund: r, bookedId } of now.unsent) {
      const nonce = restNonce(a.decisionNonce, bookedId, now.rows.length + ids.length + 1);
      const terms = { reason: r.reason, waiverReason: r.waiverReason, by: a.by };
      if (bookedId) {
        ids.push({ id: await saveAgain(tx, now.rows.find((x) => x.id === bookedId)!, { ...terms, nonce }), resumed: false });
        continue;
      }
      const payment = payments.find((p) => p.id === r.paymentId);
      const plan = planRefund(await partsOfPayment(tx, a.orderId, r.paymentId), requestOf(r));
      if (!payment || plan.amountCents !== r.amountCents) throw new MarketRuleError("refund_changed", "What's left of this payment has changed since this was approved, so the rest can't be sent.");
      ids.push({ id: await savePiece(tx, { ...terms, orderId: a.orderId, subOrderId: r.subOrderId }, { payment, plan, nonce, simulated }), resumed: false });
    }
    return ids;
  }, TX_OPTIONS);
  for (const { id, resumed } of saved) await runRefund(gateway, id, { resumed, by: a.by });
}

/**
 * The seller can't send a paid order and cancels it. Only their part is refunded, with its
 * shipping, and the stock goes back on sale. The card fee stays with the seller (R8). `check` is asked under the order's
 * lock, before anything is saved, and stops the cancellation by throwing.
 */
export async function cancelSubOrder(a: { subOrderId: string; sellerId: string; reason: string; by: AuditBy; now?: Date; check?: (tx: Tx) => Promise<void> }, loadGateway: LoadGateway = getGateway): Promise<RefundResult> {
  const reason = requireNote(a.reason);
  const now = a.now ?? new Date();
  const nonce = "cancel:" + a.subOrderId;
  const gateway = await loadGateway();
  const saved = await db.$transaction(async (tx) => {
    const head = await tx.marketSubOrder.findFirst({ where: { id: a.subOrderId, sellerId: a.sellerId, order: { paidAt: { not: null } }, ...GOODS_PART }, select: { orderId: true, order: { select: { simulated: true } } } });
    if (!head) throw new MarketRuleError("not_found", "That order doesn't exist.", 404);
    assertSameMode(gateway, head.order.simulated);
    const { orderId } = head;
    await lockOrder(tx, orderId);
    await a.check?.(tx);
    const before = await tx.marketRefund.findUnique({ where: { nonce }, select: { id: true } });
    if (before) return { id: before.id, orderId, resumed: true };
    // Part of it may have been refunded in Stripe already, and nobody has said for which seller. The buyer could be paid twice.
    // A review of the whole order has a hold on this part too. One that's only about another seller doesn't stop this one.
    if (await tx.marketPayoutHold.findFirst({ where: { subOrderId: a.subOrderId, reason: "SELLER_REVIEW", releasedAt: null }, select: { id: true } })) {
      throw new MarketRuleError("under_review", "This order is under review, so it can't be canceled yet. Contact support.");
    }
    const part = (await loadParts(tx, orderId)).find((p) => p.id === a.subOrderId)!;
    if (!canMove(part.status, "CANCELED")) throw new MarketRuleError("wrong_status", "Only an order that hasn't shipped can be canceled. Reload the page to see where it is.");
    const { ids: [id], amountCents } = await saveRefund(tx, { orderId, subOrderId: part.id, request: everythingLeft([part]), reason, waiverReason: null, nonce, by: a.by });
    const moved = await tx.marketSubOrder.updateMany({ where: { id: part.id, sellerId: a.sellerId, status: { in: movesInto("CANCELED") } }, data: { status: "CANCELED", canceledAt: now, canceledBy: a.by.actor.id ?? "unknown" } });
    if (moved.count !== 1) throw new MarketRuleError("wrong_status", "This order changed while you were looking. Reload the page.");
    await restoreVariantStock(tx, part.lines.flatMap((l) => (l.variantId ? [{ variantId: l.variantId, quantity: l.quantity }] : [])));
    await marketAuditTx(tx, "market.suborder.canceled", { ...a.by, resource: "MarketSubOrder", resourceId: part.id, metadata: { orderId, sellerId: a.sellerId, from: part.status, to: "CANCELED", refundId: id, amountCents } });
    await notifyCanceled(tx, { subOrderId: part.id, amountCents });
    return { id, orderId, resumed: false };
  }, TX_OPTIONS);
  const result = await runRefund(gateway, saved.id, { resumed: saved.resumed, by: a.by });
  await sendEmails(saved.orderId);
  return result;
}

/**
 * Saves the refund for a booking that is being canceled: everything the buyer paid that they don't have back. The
 * caller moves the booking in the same transaction, and calls runRefund() after it. The card fee stays with the seller (R8, Q6).
 */
export async function saveBookingCancelRefund(tx: Tx, a: { orderId: string; subOrderId: string; reason: string; by: AuditBy }): Promise<{ id: string; amountCents: number }> {
  if (await tx.marketPayoutHold.findFirst({ where: { subOrderId: a.subOrderId, reason: "SELLER_REVIEW", releasedAt: null }, select: { id: true } })) {
    throw new MarketRuleError("under_review", "This booking is under review, so it can't be canceled yet. Contact support.");
  }
  const { ids: [id], amountCents } = await saveRefund(tx, { ...a, request: everythingLeft(await loadParts(tx, a.orderId)), waiverReason: null, nonce: "cancel:" + a.subOrderId });
  return { id, amountCents };
}

/** For the seller's side of a canceled booking: we take over the card fee after all. Super Admin only, and the route checks that. */
export const waiveCancelFee = (a: WaiveCancelFee, loadGateway: LoadGateway = getGateway): Promise<number> => auditRefusals(a.by, () => takeOverFee(a, loadGateway));

interface WaiveCancelFee {
  orderId: string;
  refundId: string;
  reason: string;
  by: AuditBy;
}

async function takeOverFee(a: WaiveCancelFee, loadGateway: LoadGateway): Promise<number> {
  const waiverReason = requireNote(a.reason);
  const r = await db.marketRefund.findFirst({ where: { id: a.refundId, orderId: a.orderId }, include: { payment: { select: { stripePaymentIntentId: true } } } });
  if (!r) throw new MarketRuleError("not_found", "That refund doesn't exist.", 404);
  const no = (code: string, message: string) => new MarketRuleError(code, message);
  const booking = await db.booking.findFirst({ where: { orderLine: { subOrder: { orderId: a.orderId } } }, select: { id: true } });
  if (!booking || !isCancel(r)) throw no("not_a_booking_cancel", "The card fee can only be taken over here for a booking that was canceled.");
  if (r.settledAt === null || r.status === "FAILED") throw no("refund_running", "This refund isn't finished yet. Wait for that first.");
  const gateway = await loadGateway();
  assertSameMode(gateway, r.simulated);
  if ((await settleProcessingFee(gateway, r.paymentId)) === "pending") throw no("fee_pending", "Stripe hasn't told us its fee yet. Try again in an hour.");
  return db.$transaction(async (tx) => {
    await lockOrder(tx, a.orderId);
    await refuseOwnOrder(tx, a.by, a.orderId, "waive_card_fee");
    const [part] = partsOf(r);
    const [own] = await partsOfPayment(tx, a.orderId, r.paymentId);
    const cents = cardFeeShare(part, own.lines) ?? 0;
    if (cents <= 0) throw no("nothing_to_waive", "The seller isn't carrying a card fee on this refund.");
    // Their next payout may have paid for it already, and money put back on a canceled booking can't be sent.
    if (-(await owedOn(tx, part.subOrderId)) < cents) throw no("fee_already_taken", FEE_TAKEN);
    const { count: first } = await tx.marketRefund.updateMany({ where: { id: r.id, waivedCents: null }, data: { processingWaived: true, waiverReason } });
    if (first === 0) throw no("already_waived", "We already took over this card fee.");
    await waiveTx(tx, { ...r, processingWaived: true, waiverReason }, a.by, a.by.actor.id ?? "unknown");
    return cents;
  }, TX_OPTIONS);
}

// ---- Doing it ----

const loadRefund = (id: string) => db.marketRefund.findUniqueOrThrow({ where: { id }, include: { payment: { select: { stripePaymentIntentId: true } } } });
type Refund = Awaited<ReturnType<typeof loadRefund>>;
const partsOf = (r: Pick<Refund, "allocation">): PartShare[] => r.allocation as unknown as PartShare[];
const requestOf = (r: Pick<Refund, "allocation">): RefundRequest => ({
  lines: partsOf(r).flatMap((p) => p.lines.map((l) => ({ lineId: l.lineId, cents: l.cents }))),
  shipping: partsOf(r).map((p) => ({ subOrderId: p.subOrderId, cents: p.shippingCents })),
});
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
    // Its own amount is counted as refunded already.
    const payments = await db.marketPayment.findMany({ where: { orderId: r.orderId, status: "PAID" }, select: { totalCents: true, refundedCents: true } });
    if (!info && !chargebackRefusal(await findOpenChargeback(db, r.orderId), leavesNothing(payments, 0)).ok) {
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

const isBookingOrder = async (tx: Tx, orderId: string) => (await tx.booking.count({ where: { orderLine: { subOrder: { orderId } } } })) > 0;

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
      if (by === "system") await alertAdmins(tx, r.orderId, "A marketplace refund failed", "The refund of " + dollars(r.amountCents) + " didn't go through. " + failure + (decisionNonceOf(r.nonce) ? " You can send it again from the buyer's case." : " You can send it again from the order page."));
      return;
    }
    // The seller has canceled and the buyer was told. Somebody has to get them their money.
    const reason = (await isBookingOrder(tx, r.orderId) ? "This booking was canceled" : "The seller canceled part of this order") + ", but the refund didn't go through. Send it again from this page.";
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
  // The bank took the money of a canceled order, and the seller's earnings on it were taken back then. Doing that again would charge them twice.
  if (await lostWhileCanceled(tx, r.orderId)) return null;
  let plan: RefundPlan;
  try {
    plan = planRefund(await partsOfPayment(tx, r.orderId, r.paymentId), requestOf(r));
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
  const closed = await tx.marketCaseDecision.findFirst({ where: { refundNonce: decisionNonceOf(r.nonce) ?? r.nonce, case: { status: "RESOLVED" } }, select: { id: true } });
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
  const parts = await loadParts(tx, r.orderId);
  const isEmpty = (p: Part) => shippingLeft(p) === 0 && p.lines.every((l) => lineLeft(l) === 0);
  // The totals count both refunds of a booking as soon as they're saved. It's only all back once Stripe has taken both.
  const isBooking = isService(parts);
  const waiting = isBooking && (await tx.marketRefund.count({ where: { orderId: r.orderId, status: "PENDING" } })) > 0;
  const isAll = (s: PartShare) => (isBooking ? !waiting && isEmpty(parts.find((p) => p.id === s.subOrderId)!) : refundsAll(s));
  for (const p of partsOf(r).filter(isAll)) {
    const { status } = await tx.marketSubOrder.findUniqueOrThrow({ where: { id: p.subOrderId }, select: { status: true } });
    // One that was canceled stays canceled.
    if (!canMove(status, "REFUNDED")) continue;
    await tx.marketSubOrder.update({ where: { id: p.subOrderId }, data: { status: "REFUNDED" } });
    await marketAuditTx(tx, "market.suborder.refunded", { ...audited(by), resource: "MarketSubOrder", resourceId: p.subOrderId, metadata: { orderId: r.orderId, sellerId: p.sellerId, from: status, to: "REFUNDED", refundId: r.id } });
    if (isBooking) await endRefundedBooking(tx, { subOrderId: p.subOrderId, refundId: r.id, by });
  }
  const all = !waiting && parts.every(isEmpty);
  // An order that ended before it was paid keeps saying so until everything is back.
  await tx.marketOrder.updateMany({ where: { id: r.orderId, ...(all ? {} : { paidAt: { not: null } }) }, data: { status: all ? "REFUNDED" : "PARTIALLY_REFUNDED" } });
}

/**
 * A booking that still held a time, or waited for its balance, ends once everything is refunded. Nobody at the shop
 * canceled it, so it doesn't count as theirs. One that was done stays done.
 */
async function endRefundedBooking(tx: Tx, a: { subOrderId: string; refundId: string; by: PayoutBy }): Promise<void> {
  const b = await tx.booking.findFirst({ where: { orderLine: { subOrderId: a.subOrderId }, status: { in: ["CONFIRMED", "AWAITING_BALANCE"] } }, select: { id: true, status: true } });
  if (!b) return;
  await tx.booking.update({ where: { id: b.id }, data: { status: "CANCELED_BY_BUYER", cancelReason: "Refunded in full by our team." } });
  await marketAuditTx(tx, "market.booking.canceled", { ...audited(a.by), resource: "Booking", resourceId: b.id, metadata: { from: b.status, to: "CANCELED_BY_BUYER", why: "refunded", refundId: a.refundId } });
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
  /** The card fee we carry. */
  cents: number;
  /** The part of it that buyer protection had covered, so the seller isn't given it. */
  protectionCents: number;
}

const waive = (r: Refund, by: PayoutBy): Promise<Waived[]> =>
  db.$transaction(async (tx) => {
    await lockOrder(tx, r.orderId);
    return waiveTx(tx, r, by, r.initiatedBy);
  }, TX_OPTIONS);

/** What a waiver that's in the ledger gave. Working it out again would count its own effect. */
async function waivedBefore(tx: Tx, refundId: string): Promise<Waived[]> {
  const rows = await tx.marketLedgerEntry.findMany({ where: { journalId: "refund:" + refundId + ":waiver", account: { in: ["PROCESSING_EXPENSE", "PROTECTION_EXPENSE"] } }, select: { subOrderId: true, sellerId: true, account: true, amountCents: true } });
  return rows.filter((e) => e.account === "PROCESSING_EXPENSE").map((e) => ({
    subOrderId: e.subOrderId!, sellerId: e.sellerId!, cents: e.amountCents, protectionCents: 0 - (rows.find((x) => x.account === "PROTECTION_EXPENSE" && x.subOrderId === e.subOrderId)?.amountCents ?? 0),
  }));
}

/** A refund that's sent again never gives the seller money that couldn't be paid out. startRefundAgain() refuses that before anything is sent. By now the buyer has been refunded, so here it's only left out. */
async function waiveTx(tx: Tx, r: Refund, by: PayoutBy, approvedBy: string): Promise<Waived[]> {
  if ((await tx.marketRefund.findUniqueOrThrow({ where: { id: r.id }, select: { waivedCents: true } })).waivedCents !== null) return waivedBefore(tx, r.id);
  const lines = new Map((await partsOfPayment(tx, r.orderId, r.paymentId)).map((p: Part) => [p.id, p.lines]));
  const waived: Waived[] = [];
  for (const p of partsOf(r)) {
    const { feeWaived } = await settledBefore(tx, r, p.subOrderId);
    const feeCents = feeWaived ? 0 : cardFeeShare(p, lines.get(p.subOrderId) ?? []) ?? 0;
    // An ordinary refund was only just booked, so nothing can have covered its fee yet and the seller gets all of it.
    const { protectionCents, creditCents } = firstIdOf(r.nonce) ? await splitWaiver(tx, r, p.subOrderId, feeCents) : { protectionCents: 0, creditCents: feeCents };
    waived.push({ subOrderId: p.subOrderId, sellerId: p.sellerId, cents: protectionCents + creditCents, protectionCents });
  }
  const total = waived.reduce((n, w) => n + w.cents, 0);
  await tx.marketRefund.update({ where: { id: r.id }, data: { waivedCents: total } });
  if (total > 0) await postJournal({ journalId: "refund:" + r.id + ":waiver", simulated: r.simulated, entries: waiverEntries(r.orderId, waived) }, { tx, actor: actorOf(by) });
  await marketAuditTx(tx, "market.refund.processing_waived", { ...audited(by), resource: "MarketRefund", resourceId: r.id, metadata: { orderId: r.orderId, waivedCents: total, fromProtectionCents: waived.reduce((n, w) => n + w.protectionCents, 0), approvedBy, simulated: r.simulated } });
  return waived;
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
    // Its case, if it had one, is the better place to pick this up.
    // One we never booked didn't settle anything.
    if (!(booked.count > 0 && (await reopenAfterBounce(tx, r, new Date()))) && isNew) await alertAdmins(tx, r.orderId, "A marketplace refund failed", reason);
  }, TX_OPTIONS);
  await sendEmails(r.orderId);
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
