// What admins decide about buyer cases. An admin recommends, a Super Admin approves, and only then
// does anything move. The refund itself is always refund.ts's, under the decision's own nonce, so
// approving twice or trying again can never refund twice. Works with the marketplace switched off.
import { randomUUID } from "crypto";
import type { MarketRefund, Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { marketAuditTx, type AuditBy } from "./audit-row";
import { FINISHED, type CaseOutcome, type CaseSnapshot, type CaseStatus } from "./case-core";
import {
  NOTE, REASON, SHORTFALL_PAYERS, checkDecidable, checkReturn, checkUnpaid, decidedCents, decisionState, isProtected, isRefund, spreadRefund, uncoveredOf, whoPays,
  type Check, type ShortfallPayer, type WhoPays,
} from "./case-decision-core";
import { notifyCase } from "./case-notify";
import { DECIDED_STEP, adminCasePath, decidedText } from "./case-text";
import { addMessage, beforeTaxLeft, caseAmounts, checkedText, loadCaseLines, paymentsLeft, sendEmails } from "./cases";
import { chargebackRefusal, findOpenChargeback } from "./chargeback-check";
import { errorKind } from "./connect-errors";
import { MarketRuleError } from "./errors";
import { getGateway, type StripeGateway } from "./gateway";
import { releasePayoutHold, requireNote } from "./holds";
import { postJournal } from "./ledger";
import { lockOrder } from "./order-changes";
import { notifyAdmins } from "./order-notify";
import { getPolicySnapshot } from "./policy";
import { settleProcessingFee } from "./processing-fee";
import { PAID_ANOTHER_WAY, previewRefund, previewRefundAgain, recoverRefunds, runRefund, sendRest, startRefund, startRefundAgain, type RefundPreview, type RefundResult } from "./refund";
import { againNonce, buyerMayHaveIt, coveredBy, firstIdOf, settledBefore, triesOf } from "./refund-again";
import { caseRefunds, ofDecision, progressOf, type OrderRefunds, type Progress } from "./refund-pieces";
import { lineLeft, shippingLeft, type PartShare, type RefundRequest } from "./refund-core";
import { resumeReversals } from "./reversals";
import { maskText } from "./scrub";
import { TX_OPTIONS, actorOf, assertSameMode, audited, owedOn, sellerDebts, type PayoutBy } from "./transfers";

type Tx = Prisma.TransactionClient;
type LoadGateway = () => Promise<StripeGateway>;

const refuse = (code: string, message: string, status = 409) => new MarketRuleError(code, message, status);
const must = (c: Check) => { if (!c.ok) throw refuse(c.code, c.message); };

/** An approval this old has no request still starting its refund. */
const CLAIM_MS = 2 * 60_000;

// ---- Reading a case ----

export interface CameBack {
  /** The first refund that came back. Later tries send the same money. */
  firstId: string;
  /** The last try that Stripe took and then sent back, and the decision it was for. */
  refundId: string;
  decisionId: string;
  outcome: CaseOutcome;
  cents: number;
  refundCents: number;
}

type DecisionHead = { id: string; refundNonce: string; outcome: CaseOutcome; amountCents: number; approvedAt: Date | null; approvedRefundCents: number | null; executedAt: Date | null };

/** The only refund of a decision on this case, when it was booked and then sent back by the bank, while no other try is alive. */
function findUnpaid(all: OrderRefunds, decisions: DecisionHead[]): CameBack | null {
  let found: CameBack | null = null;
  for (const d of decisions) {
    const { state, sentCents, pieces: [r] } = progressOf(all, d);
    if (sentCents > 0) return null;
    // One that Stripe refused was never booked, and the buyer isn't waiting for it.
    if (state === "failed" && all.booked.has(r.id)) found = { firstId: firstIdOf(r.nonce) ?? r.id, refundId: r.id, decisionId: d.id, outcome: d.outcome, cents: d.amountCents, refundCents: r.amountCents };
  }
  return found;
}

/** An approved refund that took two, and of which some didn't get to the buyer. */
export interface PartSent {
  decisionId: string;
  sentCents: number;
  leftCents: number;
  /** The refunds the bank sent back, when that's all that is missing. Then it's all in the ledger, and the case can be closed by hand. Null when Stripe refused one. */
  cameBack: string[] | null;
}

function findPart(all: OrderRefunds, decisions: DecisionHead[]): PartSent | null {
  for (const d of decisions) {
    // One that was carried out already is only looked at while its case is open again, after a refund of it bounced.
    if (!d.approvedAt) continue;
    const { state, unsent, sentCents } = progressOf(all, d);
    if (state !== "part") continue;
    const firstIds = unsent.flatMap((u) => (u.bookedId ? [u.bookedId] : []));
    return { decisionId: d.id, sentCents, leftCents: (d.approvedRefundCents ?? 0) - sentCents, cameBack: unsent.length > 0 && firstIds.length === unsent.length ? firstIds : null };
  }
  return null;
}

async function load(tx: Tx, caseId: string) {
  const c = await tx.marketCase.findUnique({
    where: { id: caseId },
    include: { seller: { select: { ownerUserId: true, members: { select: { userId: true } } } }, decisions: { orderBy: { seq: "asc" } } },
  });
  if (!c) throw refuse("not_found", "That case doesn't exist.", 404);
  const [line] = await loadCaseLines(tx, { buyerId: c.buyerId, lineId: c.lineId });
  const part = line.subOrder.order.subOrders.find((s) => s.id === c.subOrderId)!;
  const all = line.subOrder.order.subOrders;
  const leftOn = (s: (typeof all)[number]) => shippingLeft(s) + s.lines.reduce((n, l) => n + lineLeft(l), 0);
  const { claimCap } = c.policySnapshot as unknown as CaseSnapshot;
  // Never more than this seller sold them. Somebody else's part of the order isn't what the case is about.
  const most = isProtected(c.kind) && claimCap === "order_amount_paid" ? Math.min(leftOn(part), beforeTaxLeft(line)) : caseAmounts(line, c.kind, c.quantity, null).usual;
  const refunds = await caseRefunds(tx, c.orderId);
  const finished = FINISHED.includes(c.status);
  const unpaid = finished ? null : findUnpaid(refunds, c.decisions);
  return {
    c, line, part, unpaid, refunds, partSent: finished ? null : findPart(refunds, c.decisions),
    // The totals still count a refund that came back.
    orderLeftCents: Math.min(all.reduce((n, s) => n + leftOn(s), 0), beforeTaxLeft(line)) + (unpaid?.cents ?? 0), fullCents: unpaid?.cents ?? Math.max(0, Math.min(c.requestedCents, most)),
  };
}
type Loaded = Awaited<ReturnType<typeof load>>;
export type LoadedCase = Loaded;
export const loadForDecision = load;

type Parties = { buyerId: string; seller: { ownerUserId: string; members: { userId: string }[] } };
export const isOwnCase = (c: Parties, userId: string): boolean => c.buyerId === userId || c.seller.ownerUserId === userId || c.seller.members.some((m) => m.userId === userId);

/** An admin can also be the buyer, or on the seller's team. Then they get no more than any other buyer or seller. */
export function refuseOwn(c: Parties, userId: string): void {
  if (isOwnCase(c, userId)) throw refuse("own_case", "You're on one side of this case, so another admin has to handle it.", 403);
}

const requestFor = (l: Loaded, cents: number): RefundRequest => {
  const request = spreadRefund(cents, { lineId: l.c.lineId, subOrderId: l.part.id, shippingLeftCents: shippingLeft(l.part), lines: l.part.lines.map((x) => ({ id: x.id, leftCents: lineLeft(x) })) });
  if (!request) throw refuse("amount_changed", "Less is left to refund than when this was recommended. Make a new recommendation.");
  return request;
};

/** Whether Stripe has, or may have, any refund these decisions started. */
const isLive = (all: OrderRefunds, decisions: { refundNonce: string }[]): boolean => decisions.some((d) => ofDecision(all, d.refundNonce).some((r) => r.status !== "FAILED"));

/** Everything that has to be true before anybody decides, asked again under the lock before anything moves. */
async function checkCase(tx: Tx, l: Loaded, a: { userId: string; outcome: CaseOutcome; cents: number; overrideReason: string | null; now: Date; decisionId?: string }): Promise<void> {
  refuseOwn(l.c, a.userId);
  must(checkDecidable(l.c, a.now));
  if (l.partSent) throw refuse("rest_not_sent", "Part of this case's refund didn't get to the buyer. A Super Admin has to send the rest before anything else can be decided.");
  const others = l.c.decisions.filter((d) => d.id !== a.decisionId);
  if (others.some((d) => d.approvedAt && !d.executedAt && d.failure === null)) throw refuse("already_running", RUNNING);
  if (isLive(l.refunds, others)) throw refuse("refunded_already", "An earlier refund on this case went through after all, so nothing more can be sent. Reload the page.");
  // The first try already waited for the item, or somebody said why it shouldn't.
  if (!l.unpaid) must(checkReturn(l.c, a.outcome, a.overrideReason));
  if (isRefund(a.outcome)) must(chargebackRefusal(await findOpenChargeback(tx, l.c.orderId), a.cents === l.orderLeftCents));
}

/** For the page: why this admin can't recommend anything right now, or null. */
export async function recommendProblem(tx: Tx, l: Loaded, userId: string, now: Date): Promise<string | null> {
  try {
    await checkCase(tx, l, { userId, outcome: "NO_REFUND", cents: 0, overrideReason: null, now });
    return null;
  } catch (err) {
    if (err instanceof MarketRuleError) return err.message;
    throw err;
  }
}

async function lockCase(tx: Tx, caseId: string): Promise<void> {
  const head = await tx.marketCase.findUnique({ where: { id: caseId }, select: { orderId: true } });
  if (!head) throw refuse("not_found", "That case doesn't exist.", 404);
  await lockOrder(tx, head.orderId);
}

const facts = (c: Loaded["c"], d: { id: string; outcome: CaseOutcome; amountCents: number }) => ({ orderId: c.orderId, subOrderId: c.subOrderId, sellerId: c.sellerId, decisionId: d.id, outcome: d.outcome, amountCents: d.amountCents });

// ---- An admin recommends ----

export interface Recommendation {
  outcome: CaseOutcome;
  /** Before tax, for a partial refund only. */
  cents: number | null;
  /** The buyer and the seller both read this once it's decided. */
  reason: string;
  /** Why a refund shouldn't wait for the item. Admins only. */
  overrideReason: string | null;
}

/** Saves a recommendation. It moves nothing, and takes the place of one that's still waiting. */
export async function recommend(a: { caseId: string; input: Recommendation; by: AuditBy; now?: Date }): Promise<{ id: string }> {
  const now = a.now ?? new Date();
  const userId = a.by.actor.id ?? "";
  const reason = checkedText(a.input.reason, REASON.min, REASON.max, "The reason");
  const overrideReason = a.input.overrideReason?.trim() ? requireNote(a.input.overrideReason) : null;
  return db.$transaction(async (tx) => {
    await lockCase(tx, a.caseId);
    const l = await load(tx, a.caseId);
    const { outcome } = a.input;
    const amount = decidedCents(outcome, a.input.cents, l.fullCents, l.unpaid);
    // The case's own state is the better explanation, so it's looked at first.
    await checkCase(tx, l, { userId, outcome, cents: amount.ok ? amount.cents : 0, overrideReason, now });
    if (!amount.ok) throw refuse(amount.code, amount.message, l.unpaid ? 409 : 400);
    const d = await tx.marketCaseDecision.create({
      data: {
        caseId: l.c.id, seq: (l.c.decisions.at(-1)?.seq ?? 0) + 1, outcome, amountCents: amount.cents, reason,
        returnOverrideReason: l.unpaid || checkReturn(l.c, outcome, null).ok ? null : overrideReason, recommendedBy: userId, createdAt: now,
        refundNonce: l.unpaid ? againNonce(l.unpaid.firstId) : "case:" + randomUUID(),
      },
    });
    await marketAuditTx(tx, "market.case.recommended", { ...a.by, resource: "MarketCase", resourceId: l.c.id, metadata: { ...facts(l.c, d), returnOverridden: d.returnOverrideReason !== null } });
    return { id: d.id };
  }, TX_OPTIONS);
}

/** A note only admins can read. Nobody on either side of the case can add one. */
export async function addNote(a: { caseId: string; body: string; by: AuditBy }): Promise<void> {
  const body = checkedText(a.body, NOTE.min, NOTE.max, "The note");
  await db.$transaction(async (tx) => {
    const c = await tx.marketCase.findUnique({ where: { id: a.caseId }, select: { id: true, orderId: true, buyerId: true, seller: { select: { ownerUserId: true, members: { select: { userId: true } } } } } });
    if (!c) throw refuse("not_found", "That case doesn't exist.", 404);
    refuseOwn(c, a.by.actor.id ?? "");
    const note = await tx.marketCaseMessage.create({ data: { caseId: c.id, authorRole: "ADMIN", authorUserId: a.by.actor.id ?? null, body, adminOnly: true }, select: { id: true } });
    await marketAuditTx(tx, "market.case.note_added", { ...a.by, resource: "MarketCase", resourceId: c.id, metadata: { orderId: c.orderId, messageId: note.id } });
  }, TX_OPTIONS);
}

// ---- What an approval would do ----

export interface ApprovalPreview {
  outcome: CaseOutcome;
  /** Before tax. */
  amountCents: number;
  /** What the buyer gets, with tax. Zero when nothing is refunded. */
  refundCents: number;
  refund: RefundPreview | null;
  pays: WhoPays | null;
  /** The policy that decides a shortfall. Null when the seller keeps the debt because it's a return. */
  payer: ShortfallPayer | null;
}

/**
 * Money we still hold for this seller on their other orders and could take a debt from, less what
 * they already owe. `otherDebtCents` is what they owe on this part that isn't from this refund:
 * an older debt, or another case. The same payout can't cover both.
 */
async function nextPayoutCents(tx: Pick<Tx, "$queryRaw">, a: { sellerId: string; subOrderId: string; simulated: boolean }, otherDebtCents: number): Promise<number> {
  const [{ cents }] = await tx.$queryRaw<{ cents: number }[]>`
    SELECT COALESCE(SUM(d."cents"), 0)::int AS "cents" FROM (
      SELECT -SUM(e."amountCents") - COALESCE((SELECT SUM(t."amountCents") FROM "MarketTransfer" t WHERE t."subOrderId" = s."id" AND t."status" = 'PENDING'), 0) AS "cents"
      FROM "MarketLedgerEntry" e JOIN "MarketSubOrder" s ON s."id" = e."subOrderId" JOIN "MarketOrder" o ON o."id" = s."orderId"
      WHERE e."account" = 'SELLER_PAYABLE' AND e."sellerId" = ${a.sellerId} AND s."id" <> ${a.subOrderId} AND o."simulated" = ${a.simulated}
        AND s."status" NOT IN ('CANCELED', 'REFUNDED')
        AND NOT EXISTS (SELECT 1 FROM "MarketPayoutHold" h WHERE h."subOrderId" = s."id" AND h."releasedAt" IS NULL)
        AND NOT EXISTS (SELECT 1 FROM "MarketRefund" f WHERE f."orderId" = s."orderId" AND f."settledAt" IS NULL)
      GROUP BY s."id"
    ) d WHERE d."cents" > 0`;
  const debts = (await sellerDebts(tx, a)).filter((d) => d.subOrderId !== a.subOrderId);
  return Math.max(0, cents - Math.max(0, otherDebtCents) - debts.reduce((n, d) => n + d.cents, 0));
}

const asPayer = (v: unknown): ShortfallPayer => {
  const payer = SHORTFALL_PAYERS.find((p) => p === v);
  if (!payer) throw refuse("policy_not_configured", "Set who pays for a shortfall on the Policy page first.", 503);
  return payer;
};

/** Before a refund that came back is sent again, Stripe has to agree that the buyer doesn't have the money. */
async function readyToSendAgain(gateway: StripeGateway, unpaid: CameBack): Promise<void> {
  await finishTakingBack(gateway, unpaid.firstId);
  const { paymentId, payment: { stripePaymentIntentId } } = await db.marketRefund.findUniqueOrThrow({ where: { id: unpaid.firstId }, select: { paymentId: true, payment: { select: { stripePaymentIntentId: true } } } });
  if (stripePaymentIntentId && (await buyerMayHaveIt(db, gateway, { firstId: unpaid.firstId, exceptId: null, paymentId, paymentIntentId: stripePaymentIntentId }))) throw refuse("paid_another_way", PAID_ANOTHER_WAY);
}

/** What Stripe took back from the seller for the earlier tries has to be known, or they could be charged twice. */
async function finishTakingBack(gateway: StripeGateway, firstId: string): Promise<void> {
  for (const t of await triesOf(db, firstId)) {
    if (!(await resumeReversals(gateway, { refundId: t.id }, "system"))) throw refuse("taking_back", "We're still finding out from Stripe what was taken back from the seller for the refund that failed. Try again in ten minutes.");
  }
}

async function quote(gateway: StripeGateway, l: Loaded, d: { outcome: CaseOutcome; amountCents: number }, waive: boolean): Promise<ApprovalPreview> {
  const { c, line } = l;
  if (!isRefund(d.outcome)) return { outcome: d.outcome, amountCents: 0, refundCents: 0, refund: null, pays: null, payer: null };
  // Unset keeps protection claims closed. A return doesn't need it: that debt stays with the seller (R9).
  const payer = isProtected(c.kind) ? asPayer((await getPolicySnapshot(["protection.shortfallPayer"]))["protection.shortfallPayer"]) : null;
  if (d.amountCents > l.fullCents) throw refuse("amount_changed", "Less is left to refund than when this was recommended. Make a new recommendation.");
  // Who pays can't be worked out without the card fee.
  for (const p of line.subOrder.order.payments) if ((await settleProcessingFee(gateway, p.id)) === "pending") throw refuse("fee_pending", "Stripe hasn't worked out its fee for this payment yet, so we can't say who pays what. That can take an hour. Try again later.");
  if (l.unpaid) await readyToSendAgain(gateway, l.unpaid);
  const refund = l.unpaid ? await previewRefundAgain({ orderId: c.orderId, firstId: l.unpaid.firstId, waive }) : await previewRefund({ orderId: c.orderId, request: requestFor(l, d.amountCents), waive });
  // The payment's total already counts one that came back.
  if (!l.unpaid && refund.amountCents > paymentsLeft(line)) throw refuse("refund_too_much", "With tax, that's more than is left of this payment. Recommend a smaller refund.");
  const [p] = refund.parts;
  const costs = { costCents: p.sellerCents - (waive ? p.cardFeeCents ?? 0 : 0), reserveCents: p.reserveCents, takeBackCents: p.takeBackCents, debtCents: p.willOweCents };
  const next = await nextPayoutCents(db, { sellerId: c.sellerId, subOrderId: c.subOrderId, simulated: c.simulated }, p.willOweCents - uncoveredOf(costs));
  const pays = whoPays({ ...costs, nextPayoutCents: next, payer: payer ?? "seller_only" });
  return { outcome: d.outcome, amountCents: d.amountCents, refundCents: refund.amountCents, refund, pays, payer };
}

/** The decision a Super Admin is looking at, as long as it's still the one to approve. */
function waiting(l: Loaded, decisionId: string) {
  const latest = l.c.decisions.at(-1);
  const d = l.c.decisions.find((x) => x.id === decisionId);
  if (!latest || !d) throw refuse("not_found", "That recommendation doesn't exist.", 404);
  if (decisionState(d, latest.seq) !== "waiting") throw refuse("not_waiting", "This recommendation isn't waiting for approval any more. Reload the page.");
  return d;
}

async function recheck(tx: Tx, l: Loaded, d: Loaded["c"]["decisions"][number], userId: string, now: Date): Promise<void> {
  await checkCase(tx, l, { userId, outcome: d.outcome, cents: d.amountCents, overrideReason: d.returnOverrideReason, now, decisionId: d.id });
  must(checkUnpaid(l.unpaid, { outcome: d.outcome, cents: d.amountCents }));
  // An ordinary refund would count the money again, and a refund can only be sent again after it came back.
  if (isRefund(d.outcome) && firstIdOf(d.refundNonce) !== (l.unpaid?.firstId ?? null)) throw refuse("amount_changed", "Things changed since this was recommended. Make a new recommendation.");
}

interface ApprovalRequest {
  caseId: string;
  decisionId: string;
  waive: boolean;
  by: AuditBy;
  now?: Date;
}

async function prepare(a: ApprovalRequest, gateway: StripeGateway): Promise<ApprovalPreview> {
  const l = await load(db, a.caseId);
  const d = waiting(l, a.decisionId);
  assertSameMode(gateway, l.c.simulated);
  await recheck(db, l, d, a.by.actor.id ?? "", a.now ?? new Date());
  return quote(gateway, l, d, a.waive && isRefund(d.outcome));
}

/** Shows who pays what. It moves nothing, though it may record Stripe's fee if that has just come in. */
export const previewApproval = async (a: ApprovalRequest, loadGateway: LoadGateway = getGateway): Promise<ApprovalPreview> => prepare(a, await loadGateway());

// ---- A Super Admin approves ----

/** "part": the refund took two, and at least one of them has to be sent again. */
export interface DecisionResult {
  state: RefundResult["state"] | "part";
  failure: string | null;
}
const DONE: DecisionResult = { state: "done", failure: null };

/**
 * Approves a decision and carries it out. The route checks that it's a Super Admin. The approval is
 * saved first and only one can win, so two people pressing the button at once refund once.
 */
export async function approve(a: Omit<ApprovalRequest, "waive"> & { waiverReason: string | null; expectedCents: number; expectedPlatformCents: number; expectedCardFeeCents: number }, loadGateway: LoadGateway = getGateway): Promise<DecisionResult> {
  const now = a.now ?? new Date();
  const waiverReason = a.waiverReason === null ? null : requireNote(a.waiverReason);
  const gateway = await loadGateway();
  // Before anything is looked up or saved, so somebody who can't approve this changes nothing.
  const l = await load(db, a.caseId);
  refuseOwn(l.c, a.by.actor.id ?? "");
  waiting(l, a.decisionId);
  await recoverEarlier(gateway, a.caseId, a.by);
  const p = await prepare({ ...a, waive: waiverReason !== null }, gateway);
  const platformCents = p.pays?.platformCents ?? 0;
  if (p.refundCents !== a.expectedCents || platformCents !== a.expectedPlatformCents || (p.refund?.ourCardFeeCents ?? 0) !== a.expectedCardFeeCents) throw refuse("decision_changed", "The amounts changed since you looked. Check them again.");
  const saved = await db.$transaction(async (tx) => {
    await lockCase(tx, a.caseId);
    const l = await load(tx, a.caseId);
    const d = waiting(l, a.decisionId);
    await recheck(tx, l, d, a.by.actor.id ?? "", now);
    await tx.marketCaseDecision.update({
      where: { id: d.id },
      data: { approvedBy: a.by.actor.id ?? "unknown", approvedAt: now, approvedRefundCents: p.refundCents, approvedPlatformCents: platformCents, shortfallPayer: p.payer, waiverReason: isRefund(d.outcome) ? waiverReason : null },
    });
    await marketAuditTx(tx, "market.case.approved", { ...a.by, resource: "MarketCase", resourceId: l.c.id, metadata: { ...facts(l.c, d), refundCents: p.refundCents, pays: p.pays, shortfallPayer: p.payer, cardFeeOnUs: waiverReason !== null, recommendedBy: d.recommendedBy } });
    if (!isRefund(d.outcome)) await resolve(tx, { c: l.c, d: { ...d, approvedBy: a.by.actor.id ?? "unknown" }, refund: null, platformCents: 0, by: a.by, now });
    return { orderId: l.c.orderId, refunds: isRefund(d.outcome) };
  }, TX_OPTIONS);
  if (!saved.refunds) {
    await sendEmails(saved.orderId);
    return DONE;
  }
  return execute(gateway, a.decisionId, a.by);
}

/** Before a new refund, one that failed earlier is looked up again: Stripe may have made it after all. */
async function recoverEarlier(gateway: StripeGateway, caseId: string, by: PayoutBy): Promise<void> {
  const { orderId, status, decisions: approved } = await db.marketCase.findUniqueOrThrow({ where: { id: caseId }, select: { orderId: true, status: true, decisions: { where: { approvedAt: { not: null } }, orderBy: { seq: "asc" }, select: { id: true, refundNonce: true, executedAt: true } } } });
  const decisions = approved.filter((d) => !isOver({ status }, d));
  const before = await caseRefunds(db, orderId);
  const failed = decisions.filter((d) => ofDecision(before, d.refundNonce).some((r) => r.status === "FAILED"));
  if (failed.length === 0) return;
  for (const p of await db.marketPayment.findMany({ where: { status: "PAID", orderId }, select: { id: true, stripePaymentIntentId: true } })) await recoverRefunds(gateway, p);
  const after = await caseRefunds(db, orderId);
  for (const d of failed) if (isLive(after, [d])) await complete(d.id, by);
}

const loadDecision = (tx: Tx, id: string) => tx.marketCaseDecision.findUniqueOrThrow({ where: { id }, include: { case: true } });

/** Sends the refund, or carries on with it. Everything it needs was saved with the approval. */
async function execute(gateway: StripeGateway, decisionId: string, by: AuditBy): Promise<DecisionResult> {
  const d = await loadDecision(db, decisionId);
  const l = await load(db, d.caseId);
  const { orderId } = d.case;
  try {
    const { pieces, unsent } = progressOf(l.refunds, d);
    const start = { orderId, reason: "Decided on case " + d.caseId, waiverReason: d.waiverReason, nonce: d.refundNonce, expectedCents: d.approvedRefundCents!, by };
    const firstId = firstIdOf(d.refundNonce);
    if (l.partSent?.decisionId === d.id) {
      for (const u of unsent) if (u.bookedId) await finishTakingBack(gateway, u.bookedId);
      await sendRest(gateway, { orderId, decisionNonce: d.refundNonce, approvedCents: d.approvedRefundCents, by, check: (tx) => checkRest(tx, d.caseId, d.id) });
    } else if (pieces.length > 0) for (const r of pieces) await runRefund(gateway, r.id, { resumed: true, by });
    else if (firstId) await startRefundAgain({ ...start, firstId }, async () => gateway);
    else await startRefund({ ...start, request: requestFor(l, d.amountCents) }, async () => gateway);
  } catch (err) {
    // A refusal before the refund was saved. Anything else may have got further, so it's left to be finished.
    if (!(err instanceof MarketRuleError) || !(await fail(d.id, err.message, by))) throw err;
    return { state: "failed", failure: err.message };
  }
  return settle(d.id, by);
}

/** Asked under the lock before the rest of a refund is sent: nothing else may have settled or paid this case. sendRest() asks about bank disputes. */
async function checkRest(tx: Tx, caseId: string, decisionId: string): Promise<void> {
  const { c, refunds } = await load(tx, caseId);
  if (FINISHED.includes(c.status)) throw refuse("case_closed", "This case is already closed.");
  const others = c.decisions.filter((d) => d.id !== decisionId);
  if (others.some((d) => d.approvedAt && !d.executedAt && d.failure === null)) throw refuse("already_running", RUNNING);
  if (isLive(refunds, others)) throw refuse("refunded_already", "Another refund on this case went through, so the rest of this one can't be sent. Reload the page.");
}

/** Carried out, and its case hasn't been opened again since. */
const isOver = (c: { status: CaseStatus }, d: { executedAt: Date | null }): boolean => d.executedAt !== null && FINISHED.includes(c.status);

const failureOf = (p: Progress<MarketRefund>) => p.unsent.map((u) => u.refund.failure).find((f) => f !== null) ?? "The refund didn't go through.";

/** Goes by what's saved about all of the decision's refunds, not by how the last request ended: somebody else may have carried on with it. */
async function settle(decisionId: string, by: PayoutBy): Promise<DecisionResult> {
  const { case: c, ...d } = await loadDecision(db, decisionId);
  if (isOver(c, d)) return DONE;
  const p = progressOf(await caseRefunds(db, c.orderId), d);
  if (p.state === "done") {
    await complete(decisionId, by);
    return DONE;
  }
  if (p.state === "open") return { state: p.pieces.some((r) => r.status === "PENDING") ? "waiting" : "finishing", failure: null };
  const failure = failureOf(p);
  if (p.state === "part") return { state: "part", failure };
  await fail(decisionId, failure, by);
  return { state: "failed", failure };
}

/** The case stays as it was, hold included, and says what went wrong. False when any of its refund is alive or was charged to the seller, so it hasn't failed. */
async function fail(decisionId: string, failure: string, by: PayoutBy, byHand = false): Promise<boolean> {
  return db.$transaction(async (tx) => {
    const { case: c } = await loadDecision(tx, decisionId);
    await lockOrder(tx, c.orderId);
    const d = await loadDecision(tx, decisionId);
    const refunds = await caseRefunds(tx, c.orderId);
    const { state } = progressOf(refunds, d);
    if (state !== "none" && state !== "failed" && !(byHand && findPart(refunds, [d])?.cameBack)) return false;
    if (d.failure !== null || isOver(c, d)) return true;
    await tx.marketCaseDecision.update({ where: { id: d.id }, data: { failure } });
    await marketAuditTx(tx, "market.case.refund_failed", { ...audited(by), resource: "MarketCase", resourceId: c.id, metadata: { orderId: c.orderId, subOrderId: c.subOrderId, sellerId: c.sellerId, decisionId: d.id, amountCents: d.amountCents, refundCents: d.approvedRefundCents, failure } });
    return true;
  }, TX_OPTIONS);
}

/** What the refunds took from the seller that nothing covered yet: not their reserve, not what was taken back, not what we still owed them. */
async function uncoveredCents(tx: Tx, refunds: Pick<MarketRefund, "id" | "nonce" | "allocation" | "waivedCents">[], subOrderId: string, debtCents: number): Promise<number> {
  let cents = 0;
  for (const r of refunds) {
    const share = (r.allocation as unknown as PartShare[]).find((p) => p.subOrderId === subOrderId);
    const { coveredCents } = await settledBefore(tx, r, subOrderId);
    cents += (share?.sellerCents ?? 0) - (r.waivedCents ?? 0) - coveredCents - (await coveredBy(tx, r.id, subOrderId));
  }
  return Math.max(0, Math.min(cents, debtCents));
}

/** The buyer got their money some other way than the refund that came back. */
interface ByHand {
  by: AuditBy;
  reason: string;
}

/** After the refund: covers what the seller can't, and settles the case. Safe to run twice. Does nothing until all of the refund is finished. */
async function complete(decisionId: string, by: PayoutBy, byHand: ByHand | null = null): Promise<boolean> {
  const now = new Date();
  const orderId = await db.$transaction(async (tx) => {
    const { case: head } = await loadDecision(tx, decisionId);
    // The seller first, then the order, like a payout, so the two can't lock each other out.
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${"market-seller:" + head.sellerId}))`;
    await lockOrder(tx, head.orderId);
    const { case: c, ...d } = await loadDecision(tx, decisionId);
    if (FINISHED.includes(c.status)) return null;
    const { state, pieces, sentCents } = progressOf(await caseRefunds(tx, c.orderId), d);
    if (byHand) await checkByHand(tx, c.id, decisionId, byHand);
    else if (state !== "done") return null;
    let platformCents = 0;
    const protectionId = "case:" + c.id + ":protection";
    if (d.shortfallPayer !== null) {
      const debtCents = 0 - (await owedOn(tx, c.subOrderId));
      const uncovered = await uncoveredCents(tx, pieces, c.subOrderId, debtCents);
      const payer = asPayer(d.shortfallPayer);
      const needed = uncovered > 0 ? whoPays({ costCents: uncovered, reserveCents: 0, takeBackCents: 0, debtCents: uncovered, nextPayoutCents: await nextPayoutCents(tx, c, debtCents - uncovered), payer }).platformCents : 0;
      // Never more than the Super Admin saw. The rest stays owed by the seller until somebody looks at it.
      // What it covered before its refund bounced counts too. Only one decision runs at a time, so all of it since the approval is this one's.
      const covered = await tx.marketLedgerEntry.findMany({ where: { orderId: c.orderId, account: "PROTECTION_EXPENSE", OR: [{ journalId: protectionId }, { journalId: { startsWith: protectionId + ":" } }] }, select: { amountCents: true, createdAt: true } });
      const before = covered.filter((e) => e.createdAt >= d.approvedAt!).reduce((n, e) => n + e.amountCents, 0);
      platformCents = Math.min(needed, Math.max(0, (d.approvedPlatformCents ?? 0) - before));
      if (platformCents > 0) {
        const entry = { type: "PROTECTION" as const, orderId: c.orderId, subOrderId: c.subOrderId, sellerId: c.sellerId, memo: "What the seller couldn't cover on a buyer case" };
        // A case that came back after its refund bounced can have been covered already, by this decision or an earlier one.
        const journalId = covered.length === 0 ? protectionId : protectionId + ":" + d.id + (covered.length > 1 ? ":" + covered.length : "");
        await postJournal({ journalId, simulated: c.simulated, entries: [{ ...entry, account: "PROTECTION_EXPENSE", amountCents: platformCents }, { ...entry, account: "SELLER_PAYABLE", amountCents: -platformCents }] }, { tx, actor: actorOf(by) });
      }
      if (needed > platformCents) await notifyAdmins(tx, { type: "MARKET_CASE_REVIEW", title: "A case cost more than was approved", body: "We couldn't take back as much from the seller as expected. We covered only what was approved, and the seller owes us the rest.", link: adminCasePath(c.id) });
    }
    await resolve(tx, { c, d, refund: { ids: pieces.map((r) => r.id), cents: byHand ? pieces.reduce((n, r) => n + r.amountCents, 0) : sentCents }, platformCents, by, now, byHand });
    return c.orderId;
  }, TX_OPTIONS);
  if (orderId) await sendEmails(orderId);
  return orderId !== null;
}

type CaseRow = Pick<Loaded["c"], "id" | "orderId" | "subOrderId" | "sellerId">;

/** Closes the case and lifts the one hold it placed. Any other hold on the order stays. */
async function resolve(tx: Tx, a: { c: CaseRow; d: { id: string; outcome: CaseOutcome; amountCents: number; approvedBy: string | null }; refund: { ids: string[]; cents: number } | null; platformCents: number; by: PayoutBy; now: Date; byHand?: ByHand | null }): Promise<void> {
  const { c, d, now, byHand = null } = a;
  const { count } = await tx.marketCase.updateMany({
    where: { id: c.id, status: { notIn: [...FINISHED] } },
    data: { status: "RESOLVED", outcome: d.outcome, resolvedCents: d.amountCents, resolvedBy: byHand ? byHand.by.actor.id ?? "unknown" : d.approvedBy, resolvedAt: now, marketRefundId: a.refund?.ids[0] ?? null },
  });
  if (count !== 1) throw refuse("case_closed", "This case is already closed.");
  // It keeps the first time, when its refund bounced and it's finished again.
  await tx.marketCaseDecision.updateMany({ where: { id: d.id, executedAt: null }, data: { executedAt: now } });
  for (const h of await tx.marketPayoutHold.findMany({ where: { subOrderId: c.subOrderId, reason: "CASE", refId: c.id, releasedAt: null }, select: { id: true } })) {
    await releasePayoutHold(tx, { holdId: h.id, note: "The case was decided.", by: a.by, now });
  }
  if (byHand) await tx.marketCaseMessage.create({ data: { caseId: c.id, authorRole: "ADMIN", authorUserId: byHand.by.actor.id ?? null, body: "Closed as refunded by hand. " + byHand.reason, adminOnly: true, createdAt: now } });
  await addMessage(tx, c.id, "SYSTEM", null, decidedText(d.outcome, d.amountCents), now);
  await marketAuditTx(tx, isRefund(d.outcome) ? "market.case.refunded" : "market.case.declined", {
    ...audited(a.by), resource: "MarketCase", resourceId: c.id,
    metadata: { orderId: c.orderId, subOrderId: c.subOrderId, sellerId: c.sellerId, decisionId: d.id, outcome: d.outcome, amountCents: d.amountCents, refundId: a.refund?.ids[0] ?? null, ...(a.refund && a.refund.ids.length > 1 ? { refundIds: a.refund.ids } : {}), refundCents: a.refund?.cents ?? 0, platformCents: a.platformCents, approvedBy: d.approvedBy, ...(byHand ? { closedByHand: true, note: maskText(byHand.reason) } : {}) },
  });
  await notifyCase(tx, c, DECIDED_STEP[d.outcome], ["BUYER", "SELLER"], now);
}

// ---- When the refund came back ----

const RUNNING = "A decision on this case was already approved and isn't finished yet.";

/** Asked again under the lock: the buyer is still unpaid by us, and nobody is sending the money right now. */
async function checkByHand(tx: Tx, caseId: string, decisionId: string, a: ByHand): Promise<void> {
  const l = await load(tx, caseId);
  refuseOwn(l.c, a.by.actor.id ?? "");
  if (l.c.decisions.some((d) => d.approvedAt && !d.executedAt && d.failure === null)) throw refuse("already_running", RUNNING);
  if (l.unpaid?.decisionId !== decisionId && !(l.partSent?.decisionId === decisionId && l.partSent.cameBack)) throw refuse("refunded_already", "This case changed while you were looking. Reload the page.");
}

/**
 * Closes a case as refunded after its refund came back and a Super Admin made sure in Stripe that
 * the buyer has the money. It sends nothing. The route checks that it's a Super Admin.
 */
export async function closeAsRefunded(a: { caseId: string; reason: string; by: AuditBy }, loadGateway: LoadGateway = getGateway): Promise<DecisionResult> {
  const reason = requireNote(a.reason);
  const l = await load(db, a.caseId);
  refuseOwn(l.c, a.by.actor.id ?? "");
  if (FINISHED.includes(l.c.status)) throw refuse("case_closed", "This case is already closed.");
  const back = l.unpaid ? { decisionId: l.unpaid.decisionId, firstIds: [l.unpaid.firstId] } : l.partSent?.cameBack ? { decisionId: l.partSent.decisionId, firstIds: l.partSent.cameBack } : null;
  if (!back) throw refuse("nothing_came_back", "No refund on this case has come back, so there's nothing to close by hand.");
  const gateway = await loadGateway();
  assertSameMode(gateway, l.c.simulated);
  // Another try may have gone through after all. Then the case settles by itself.
  await recoverEarlier(gateway, a.caseId, a.by);
  for (const firstId of back.firstIds) await finishTakingBack(gateway, firstId);
  await fail(back.decisionId, "The refund came back from the buyer's bank.", a.by, true);
  if (!(await complete(back.decisionId, a.by, { by: a.by, reason }))) throw refuse("case_closed", "This case is already closed. Reload the page.");
  return DONE;
}

// ---- Finishing one that was cut off ----

/** A Super Admin carries on with an approved decision that hasn't finished, or sends the part of its refund that failed. */
export async function finishDecision(a: { caseId: string; decisionId: string; by: AuditBy; now?: Date }, loadGateway: LoadGateway = getGateway): Promise<DecisionResult> {
  const l = await load(db, a.caseId);
  const d = l.c.decisions.find((x) => x.id === a.decisionId);
  if (!d?.approvedAt) throw refuse("not_found", "There's no approved decision to finish.", 404);
  refuseOwn(l.c, a.by.actor.id ?? "");
  if (isOver(l.c, d)) return DONE;
  if (d.failure !== null && l.partSent?.decisionId !== d.id) throw refuse("decision_failed", "This one failed. Make a new recommendation to try again.");
  const started = ofDecision(l.refunds, d.refundNonce).length;
  if (!started && (a.now ?? new Date()).getTime() - d.approvedAt.getTime() < CLAIM_MS) throw refuse("already_running", "This was approved a moment ago and is still running. Give it two minutes.");
  const gateway = await loadGateway();
  assertSameMode(gateway, l.c.simulated);
  return execute(gateway, d.id, a.by);
}

export interface ResumeReport {
  settled: number;
  failed: number;
}

/**
 * Hourly: settles cases whose refund has finished since, and records refunds that failed. It
 * never decides anything. It can complete a refund a Super Admin approved, when that refund was
 * already saved: it looks for it in Stripe first, and only sends it when it isn't there. An
 * approval whose refund wasn't even saved waits for a Super Admin, and so does the part of one that failed.
 */
export async function resumeDecisions(opts: { limit?: number } = {}, loadGateway: LoadGateway = getGateway): Promise<ResumeReport> {
  const report: ResumeReport = { settled: 0, failed: 0 };
  const open = await db.marketCaseDecision.findMany({ where: { approvedAt: { not: null }, case: { status: { notIn: [...FINISHED] } } }, orderBy: [{ approvedAt: "desc" }, { id: "asc" }], take: opts.limit ?? 100, select: { id: true, refundNonce: true, approvedRefundCents: true, failure: true, case: { select: { orderId: true } } } });
  for (const d of open) {
    try {
      const { state, pieces } = progressOf(await caseRefunds(db, d.case.orderId), d);
      if (state === "none" || state === "part" || (state === "failed" && d.failure !== null)) continue;
      for (const r of pieces) if (r.status !== "FAILED" && r.settledAt === null) await runRefund(await loadGateway(), r.id, { resumed: true, by: "system" });
      const result = await settle(d.id, "system");
      if (result.state === "done") report.settled += 1;
    } catch (err) {
      report.failed += 1;
      console.error("[market] case decision not finished:", d.id, errorKind(err));
    }
  }
  return report;
}
