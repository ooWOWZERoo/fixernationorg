// Bank disputes. Stripe has the last word: syncChargeback() reads the dispute again every time and
// works from that, so it doesn't matter which event called it, how late it is or how often it comes.
// Everything here runs with the marketplace switched off too.
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { marketAuditTx } from "./audit-row";
import { collectedCents, collectedPart } from "./booking-core";
import {
  CLAIM_MS, canceledPartEntries, canceledPartJournal, CLOSED_STATUSES, DISPUTE_POLICIES, HOUR_MS, RESPOND_STATUSES, alertsDue, attentionFor, isClosed, isInOurFavor, isInquiry, isUnanswered, leftWithTax, lateWinEntries, lossEntries, lostAsRefund, sellerBears, sellerDueAt, shareLoss, stageOf, totalsOf, transactionEntries,
  type Attention, type DisputePolicy,
} from "./chargeback-core";
import { adminChargebackPath, attentionText, reasonText, sellerChargebackNotice, sellerChargebackPath, type ChargebackStep } from "./chargeback-text";
import { mustBeRecorded, ownerByGroup, ownerOfCharge } from "./charge-owner";
import { restoreLineCommission, reverseLineCommission } from "./commission";
import { errorKind } from "./connect-errors";
import { MarketError } from "./errors";
import { draftOf } from "./evidence";
import type { DisputeInfo, StripeGateway } from "./gateway/types";
import { placePayoutHold, releasePayoutHold } from "./holds";
import { postJournal } from "./ledger";
import { lockOrder } from "./order-changes";
import { notifyAdmins, sendPendingMarketNotifications } from "./order-notify";
import { ordersOfParty } from "./party";
import { getPolicy } from "./policy";
import { planRefund } from "./refund-core";
import { planTakeBack, resumeReversals } from "./reversals";
import { formatCents } from "./terms-form";
import { TX_OPTIONS, actorOf, assertSameMode, audited, newId, owedOn, resumeTransfers, type PayoutBy } from "./transfers";

type Tx = Prisma.TransactionClient;

const include = { allocations: { orderBy: { subOrderId: "asc" } }, reversals: { select: { id: true, status: true, amountCents: true } }, order: { select: { payments: { select: { status: true, amountCents: true } }, subOrders: { orderBy: { id: "asc" }, include: { lines: { orderBy: { id: "asc" } }, seller: { select: { displayName: true, ownerUserId: true } } } } } } } satisfies Prisma.MarketChargebackInclude;
/** A booking counts as what was paid of it, as it does for a refund. A deposit isn't the whole price. */
export async function loadChargeback(tx: Tx, id: string) {
  const c = await tx.marketChargeback.findUniqueOrThrow({ where: { id }, include });
  const paid = collectedCents(c.order.payments);
  const subOrders = c.order.subOrders.map((s) => (paid > 0 && s.lines.some((l) => l.type === "SERVICE") ? collectedPart(s, paid) : s));
  return { ...c, order: { ...c.order, subOrders } };
}
export type Chargeback = Awaited<ReturnType<typeof loadChargeback>>;

export const policyOf = (c: Pick<Chargeback, "policySnapshot">): DisputePolicy => c.policySnapshot as unknown as DisputePolicy;
const takenCents = (c: Pick<Chargeback, "withdrawnCents" | "reinstatedCents">) => c.withdrawnCents - c.reinstatedCents;
export const chargebackFacts = (c: Pick<Chargeback, "orderId" | "stripeDisputeId" | "amountCents" | "reason" | "stripeStatus" | "simulated">) => ({ orderId: c.orderId, stripeDisputeId: c.stripeDisputeId, amountCents: c.amountCents, reason: c.reason, status: c.stripeStatus, simulated: c.simulated });

/** What wasn't set when it opened takes the value it has now, and keeps it. */
async function fillPolicy(tx: Tx, before: DisputePolicy | null): Promise<DisputePolicy> {
  const out = { ...before } as DisputePolicy;
  for (const key of DISPUTE_POLICIES) {
    if (out[key] !== undefined && out[key] !== null) continue;
    const p = await getPolicy(key, tx);
    out[key] = p.configured ? p.value : null;
  }
  return out;
}

export async function noticeAdmins(tx: Tx, chargebackId: string, title: string, body: string): Promise<void> {
  await notifyAdmins(tx, { type: "MARKET_CHARGEBACK", title, body, link: adminChargebackPath(chargebackId) });
}

/** Everybody whose part it can still be about: all of them until it's divided, then the ones with a share. */
const concerned = (c: Chargeback) => c.order.subOrders.filter((s) => c.allocations.length === 0 || c.allocations.some((a) => a.subOrderId === s.id && a.amountCents > 0));

async function noticeSellers(tx: Tx, c: Chargeback, step: ChargebackStep, now: Date): Promise<void> {
  for (const s of concerned(c)) {
    const text = sellerChargebackNotice(step, s.seller.displayName);
    await tx.notification.create({ data: { userId: s.seller.ownerUserId, type: "MARKET_CHARGEBACK", title: text.title, body: text.body, link: sellerChargebackPath(c.id) } });
    await tx.marketNotification.createMany({ data: [{ kind: "SELLER_CHARGEBACK", ref: c.id + ":" + step + ":" + s.id, orderId: c.orderId, subOrderId: s.id, nextAttemptAt: now }], skipDuplicates: true });
  }
}

export const sendChargebackEmails = (orderId: string) =>
  sendPendingMarketNotifications({ orderId }).catch((err) => console.error("[market] dispute email not sent yet:", orderId, errorKind(err)));

// ---- Holds ----

/** Who holds.ts says did it when no person did. */
const SYSTEM = "system:market";

const holdNote = (c: Pick<Chargeback, "amountCents" | "stripeStatus">) => "The buyer's bank " + (isInquiry(c.stripeStatus) ? "asked about a payment of " : "opened a dispute for ") + formatCents(c.amountCents) + ".";

/** Stops the payout on every part it can be about, and lets go of the ones it isn't about any more. */
export async function matchHolds(tx: Tx, c: Chargeback, by: PayoutBy, now: Date): Promise<void> {
  const wanted = new Set(concerned(c).map((s) => s.id));
  for (const s of c.order.subOrders) if (wanted.has(s.id)) await placePayoutHold(tx, { subOrderId: s.id, reason: "CHARGEBACK", refId: c.stripeDisputeId, note: holdNote(c), by, now });
  await releaseHolds(tx, c, "None of the disputed amount is about this seller.", by, now, (subOrderId) => !wanted.has(subOrderId));
}

/** For a loss that isn't booked yet. A hold that went by itself comes back, and one a person lifted stays lifted. */
async function holdUnbookedLoss(tx: Tx, c: Chargeback, now: Date): Promise<void> {
  for (const s of concerned(c)) {
    const last = await tx.marketPayoutHold.findFirst({ where: { subOrderId: s.id, reason: "CHARGEBACK", refId: c.stripeDisputeId }, orderBy: [{ placedAt: "desc" }, { id: "desc" }], select: { releasedBy: true } });
    if (!last?.releasedBy || last.releasedBy === SYSTEM) await placePayoutHold(tx, { subOrderId: s.id, reason: "CHARGEBACK", refId: c.stripeDisputeId, note: holdNote(c), by: "system", now });
  }
}

async function releaseHolds(tx: Tx, c: Pick<Chargeback, "orderId" | "stripeDisputeId">, note: string, by: PayoutBy, now: Date, which: (subOrderId: string) => boolean = () => true): Promise<void> {
  const open = await tx.marketPayoutHold.findMany({ where: { subOrder: { orderId: c.orderId }, reason: "CHARGEBACK", refId: c.stripeDisputeId, releasedAt: null }, orderBy: { id: "asc" }, select: { id: true, subOrderId: true } });
  for (const h of open) if (which(h.subOrderId)) await releasePayoutHold(tx, { holdId: h.id, note, by, now });
}

// ---- Who it's about, and what they'd pay ----

/** What's left of the buyer's money on each part, after refunds and after other disputes that were lost for good. */
async function leftOnParts(tx: Tx, c: Chargeback): Promise<Map<string, number>> {
  const lost = await tx.marketChargebackAllocation.findMany({ where: { subOrder: { orderId: c.orderId }, chargebackId: { not: c.id }, chargeback: { lostAt: { not: null }, lateWinAt: null } }, select: { subOrderId: true, amountCents: true } });
  return new Map(c.order.subOrders.map((s) => [s.id, Math.max(0, leftWithTax(s) - lost.filter((l) => l.subOrderId === s.id).reduce((n, l) => n + l.amountCents, 0))]));
}

/** Splits an amount the way it was allocated, with what each seller would pay under the policy. */
async function sharesOf(tx: Tx, c: Chargeback, cents: number) {
  const left = await leftOnParts(tx, c);
  const shares = shareLoss(cents, c.allocations.map((a) => ({ subOrderId: a.subOrderId, amountCents: a.amountCents, leftCents: left.get(a.subOrderId) ?? 0 })), sellerBears(policyOf(c), c.reason) ?? false);
  return shares.map((s) => ({ ...s, leftCents: left.get(s.subOrderId) ?? 0, part: c.order.subOrders.find((p) => p.id === s.subOrderId)! })).map((s) => ({ ...s, sellerId: s.part.sellerId }));
}

/** Saves who it's about. Until the loss is recorded, the seller's share is only what they would pay today. */
export async function setAllocations(tx: Tx, c: Chargeback, amounts: { subOrderId: string; amountCents: number }[], setBy: string): Promise<Chargeback> {
  for (const a of amounts) {
    await tx.marketChargebackAllocation.upsert({
      where: { chargebackId_subOrderId: { chargebackId: c.id, subOrderId: a.subOrderId } },
      create: { chargebackId: c.id, subOrderId: a.subOrderId, amountCents: a.amountCents, sellerShareCents: 0, setBy }, update: { amountCents: a.amountCents, sellerShareCents: 0, setBy },
    });
  }
  const fresh = await loadChargeback(tx, c.id);
  for (const s of await sharesOf(tx, fresh, fresh.amountCents)) await tx.marketChargebackAllocation.updateMany({ where: { chargebackId: c.id, subOrderId: s.subOrderId }, data: { sellerShareCents: s.sellerShareCents } });
  return loadChargeback(tx, c.id);
}

/** One seller needs no decision. With several, an admin has to say who it's about, again if the amount changed. */
async function allocateByItself(tx: Tx, c: Chargeback): Promise<Chargeback> {
  if (c.lostAt) return c;
  if (c.order.subOrders.length === 1) return setAllocations(tx, c, [{ subOrderId: c.order.subOrders[0].id, amountCents: c.amountCents }], SYSTEM);
  const sum = c.allocations.reduce((n, a) => n + a.amountCents, 0);
  if (c.allocations.length === 0 || sum === c.amountCents) return c;
  await tx.marketChargebackAllocation.deleteMany({ where: { chargebackId: c.id } });
  return loadChargeback(tx, c.id);
}

// ---- Reading it from Stripe ----

export type SyncResult = { state: "synced"; chargebackId: string } | { state: "not_ours" | "no_order" };

/** A charge with our mark on it and no order. Somebody has to answer that dispute in Stripe. Told once. */
export async function alertNoOrder(kind: "dispute" | "fraud_warning", stripeId: string): Promise<void> {
  const link = "/admin/market/chargebacks?unmatched=" + encodeURIComponent(stripeId);
  await db.$transaction(async (tx) => {
    await lockOrder(tx, "unmatched:" + stripeId);
    if (await tx.notification.findFirst({ where: { type: "MARKET_CHARGEBACK", link }, select: { id: true } })) return;
    await marketAuditTx(tx, "market.chargeback.unmatched", { actor: "system", resource: "MarketChargeback", resourceId: stripeId, metadata: { kind } });
    await notifyAdmins(tx, { type: "MARKET_CHARGEBACK", title: kind === "dispute" ? "A dispute has no order" : "A fraud warning has no order", body: "Stripe has " + (kind === "dispute" ? "a dispute" : "a fraud warning") + " (" + stripeId + ") on a marketplace charge, but no order here matches it. Look it up in Stripe and deal with it there.", link });
  }, TX_OPTIONS);
}

/** Null when a newer reading was saved while this one was on its way. */
async function readAndSave(gateway: StripeGateway, disputeId: string, by: PayoutBy): Promise<(SyncResult & { orderId?: string }) | null> {
  const readAt = new Date();
  const d = await gateway.retrieveDispute(disputeId);
  if (d.id !== disputeId) throw new MarketError("dispute_mismatch", "Stripe answered about a different dispute.");
  const known = await db.marketChargeback.findUnique({ where: { stripeDisputeId: d.id }, select: { orderId: true, simulated: true, stripeChargeId: true } });
  let owner: { orderId: string; simulated: boolean; stripeChargeId: string | null } | null = known;
  if (!owner) {
    const found = (await ownerOfCharge(d.chargeId, d.paymentIntentId)) ?? (d.chargeId ? await ownerByGroup(gateway, d.chargeId) : null);
    if (!found) return { state: "not_ours" };
    if (found.paymentId === null) {
      await alertNoOrder("dispute", d.id);
      return { state: "no_order" };
    }
    owner = await mustBeRecorded(gateway, found.paymentId);
  }
  const { orderId, simulated } = owner;
  const chargeId = d.chargeId ?? owner.stripeChargeId ?? "";
  assertSameMode(gateway, simulated);
  const transactions = await gateway.retrieveBalanceTransactionsForDispute(d.id);
  return db.$transaction(async (tx) => {
    await lockOrder(tx, orderId);
    const before = await tx.marketChargeback.findUnique({ where: { stripeDisputeId: d.id } });
    if (before && before.syncedAt >= readAt) return null;
    const id = before?.id ?? newId("mcb_");
    for (const t of transactions) {
      const entries = transactionEntries({ orderId, disputeId: d.id }, t);
      if (entries.length > 0) await postJournal({ journalId: "chargeback:" + id + ":txn:" + t.id, simulated, entries }, { tx, actor: "system" });
    }
    await save(tx, { id, orderId, chargeId, simulated, d, before, totals: totalsOf(transactions), readAt, by });
    return { state: "synced" as const, chargebackId: id, orderId };
  }, TX_OPTIONS);
}

interface Reading {
  id: string;
  orderId: string;
  chargeId: string;
  simulated: boolean;
  d: DisputeInfo;
  before: Prisma.MarketChargebackGetPayload<object> | null;
  totals: ReturnType<typeof totalsOf>;
  readAt: Date;
  by: PayoutBy;
}

/** Saves what Stripe says, and what follows from it before any money of ours moves. */
async function save(tx: Tx, a: Reading): Promise<void> {
  const { id, d, before, readAt } = a;
  const stage = stageOf(d.status);
  const closed = isClosed(d.status);
  const policy = await fillPolicy(tx, before && policyOf(before));
  const evidenceDueAt = d.evidenceDueAt === null ? before?.evidenceDueAt ?? null : new Date(d.evidenceDueAt * 1000);
  // The bank turned its question into a dispute, so there's a new answer to give.
  const escalated = before !== null && before.isInquiry && !isInquiry(d.status) && stage === "respond";
  const answered = before?.evidenceSubmittedAt ?? null;
  const draft = draftOf(before?.evidenceDraft);
  // What Stripe counted before this wait isn't an answer to it. If Stripe starts counting again, so do we.
  const sentBefore = escalated || (!before && stage === "respond") ? d.submissionCount : Math.min(draft.sentBefore ?? 0, d.submissionCount);
  // Sent by us just now, by a run that died before it could say so, or by hand in Stripe.
  const newlySent = !answered && ((d.submissionCount > sentBefore && stage !== "respond") || (escalated && before.decision === "CHALLENGE"));
  // An answer we never heard back about, and Stripe doesn't have it. Whoever sent it is done by now, so it can be written and sent again.
  const lapsed = !escalated && !answered && !!before?.decidedAt && readAt.getTime() - before.decidedAt.getTime() >= CLAIM_MS && isUnanswered(d, sentBefore);
  // Stripe repeats its old reply to a key it has seen, and the key comes from the version.
  const version = draft.version + (escalated || lapsed ? 1 : 0);
  const dueMoved = evidenceDueAt?.getTime() !== before?.evidenceDueAt?.getTime();
  const data = {
    amountCents: d.amountCents, reason: d.reason, stripeStatus: d.status, isInquiry: isInquiry(d.status), refundable: d.isChargeRefundable, evidenceDueAt,
    sellerDueAt: before?.sellerDueAt && !dueMoved ? before.sellerDueAt : sellerDueAt(readAt, evidenceDueAt, policy),
    ...a.totals, policySnapshot: policy as unknown as Prisma.InputJsonValue, syncedAt: readAt, closedAt: closed ? before?.closedAt ?? readAt : null,
    ...(newlySent && !escalated ? { evidenceSubmittedAt: readAt, submittedBy: before?.decision === "CHALLENGE" ? before.decidedBy : "stripe" } : {}),
    ...(escalated ? { evidenceSubmittedAt: null, submittedBy: null, decision: null, decidedAt: null, decidedBy: null, bufferAlertedAt: null, dueAlertedAt: null } : {}),
    ...(lapsed ? { decision: null, decidedAt: null, decidedBy: null } : {}),
    ...(version !== draft.version || sentBefore !== (draft.sentBefore ?? 0) ? { evidenceDraft: { ...draft, version, sentBefore } as unknown as Prisma.InputJsonValue } : {}),
  };
  if (before) await tx.marketChargeback.update({ where: { id }, data });
  else {
    const booking = await tx.booking.findFirst({ where: { orderLine: { subOrder: { orderId: a.orderId } } }, select: { id: true } });
    await tx.marketChargeback.create({ data: { id, stripeDisputeId: d.id, stripeChargeId: a.chargeId, orderId: a.orderId, bookingId: booking?.id ?? null, simulated: a.simulated, ...data } });
  }
  const saved = await loadChargeback(tx, id);
  const c = await allocateByItself(tx, saved);
  const undivided = saved.allocations.length > 0 && c.allocations.length === 0;
  const log = (what: string, extra: Record<string, unknown> = {}, by: PayoutBy = "system") => marketAuditTx(tx, "market.chargeback." + what, { ...audited(by), resource: "MarketChargeback", resourceId: id, metadata: { ...chargebackFacts(c), ...extra } });
  const inquiry = c.isInquiry;

  if (!before) await log("opened", { inquiry, policy, evidenceDueAt });
  if (newlySent) await log("submitted", { decidedBy: before?.decision === "CHALLENGE" ? before.decidedBy : "stripe" }, a.by);
  if (lapsed) await log("answer_not_sent", { decision: before?.decision, decidedBy: before?.decidedBy });
  if (closed && !before?.closedAt && before?.decision === "ACCEPT" && stage === "lost") await log("accepted", { decidedBy: before.decidedBy }, a.by);

  // One that opened, turned serious or came back. A hold a Super Admin lifted in between stays lifted.
  const isNews = !before || escalated || (before.closedAt !== null && !closed);
  if (isNews && !closed) {
    await matchHolds(tx, c, "system", readAt);
    await noticeSellers(tx, c, inquiry ? "ASKED" : "OPENED", readAt);
    const due = c.evidenceDueAt ? " Stripe needs an answer by " + c.evidenceDueAt.toISOString().slice(0, 16).replace("T", " ") + " UTC." : "";
    await noticeAdmins(tx, id, inquiry ? "A bank has a question about a payment" : "A marketplace payment is disputed", (inquiry ? "The buyer's bank asked about a payment of " : "The buyer's bank opened a dispute for ") + formatCents(c.amountCents) + ": " + reasonText(c.reason).toLowerCase() + ". Payouts for this order are on hold." + due);
  } else if (undivided && !isInOurFavor(d.status)) {
    // The amount changed, so it can be about any of them again, whatever was decided before.
    await matchHolds(tx, c, "system", readAt);
  } else if (stage === "lost" && !c.lostAt) {
    // It may have been over before we heard of it, or have closed once already. Nothing is paid out until the loss is booked.
    await holdUnbookedLoss(tx, c, readAt);
  }
  // A loss closes it too, so a win can still come after that.
  if (isInOurFavor(d.status) && !(before && isInOurFavor(before.stripeStatus))) {
    await releaseHolds(tx, c, stage === "won" ? "We won the dispute." : "The bank closed its question.", "system", readAt);
    if (!c.lostAt) {
      await log("won", { withoutDispute: stage === "dropped" });
      if (before) await noticeSellers(tx, c, "WON", readAt);
      await noticeAdmins(tx, id, stage === "won" ? "We won a bank dispute" : "A bank closed its question", stage === "won" ? "The bank decided in our favor on " + formatCents(c.amountCents) + ". The payout hold is lifted." : "It didn't turn into a dispute. The payout hold is lifted.");
    }
  }
}

/**
 * Brings one dispute up to date with Stripe and does whatever that calls for. Safe to call from any
 * event, in any order, twice at once. "not_ours" is a book or a membership.
 */
export async function syncChargeback(gateway: StripeGateway, disputeId: string, opts: { by?: PayoutBy } = {}): Promise<SyncResult> {
  const by = opts.by ?? "system";
  for (let i = 0; i < 4; i++) {
    const r = await readAndSave(gateway, disputeId, by);
    if (!r) continue;
    if (r.state !== "synced") return { state: r.state };
    await carryOn(gateway, r.chargebackId, by);
    await sendChargebackEmails(r.orderId!);
    return { state: "synced", chargebackId: r.chargebackId };
  }
  throw new MarketError("chargeback_busy", "This dispute kept changing while it was being read.");
}

// ---- What follows for the money ----

/** Every step looks at what's saved and does nothing when it isn't its turn, so this can be cut off and run again. */
export async function carryOn(gateway: StripeGateway, id: string, by: PayoutBy): Promise<void> {
  const c = await loadChargeback(db, id);
  assertSameMode(gateway, c.simulated);
  const stage = stageOf(c.stripeStatus);
  const early = policyOf(c)["disputes.reversalTiming"] === "at_open" && !c.isInquiry && (stage === "respond" || stage === "review");
  if ((stage === "lost" && !c.lostAt) || early) {
    // A payout that may be on its way has to be known first, or its money would be missed.
    await resumeTransfers(gateway, { subOrderIds: c.order.subOrders.map((s) => s.id), now: new Date(), by });
    if (early) await takeBackEarly(id, by);
    else await bookLoss(id, by);
  }
  if (stage === "won" && c.lostAt && !c.lateWinAt) await bookLateWin(id, by);
  await resumeReversals(gateway, { chargebackId: id }, by);
  await finishRecovery(id, by);
  await noteAttention(id);
}

const payoutsMoving = async (tx: Tx, orderId: string) => (await tx.marketTransfer.count({ where: { subOrder: { orderId }, status: "PENDING" } })) > 0;

async function locked<T>(id: string, fn: (tx: Tx, c: Chargeback) => Promise<T>): Promise<T> {
  const { orderId } = await db.marketChargeback.findUniqueOrThrow({ where: { id }, select: { orderId: true } });
  return db.$transaction(async (tx) => {
    await lockOrder(tx, orderId);
    return fn(tx, await loadChargeback(tx, id));
  }, TX_OPTIONS);
}

type LossShare = Awaited<ReturnType<typeof sharesOf>>[number];

/**
 * A part that was canceled, and whose refund the dispute stopped, is never paid out and can't be refunded any more. So
 * the lost money's share of the seller's earnings and of our fee goes back, right after the loss is booked. A part that was
 * really refunded has nothing left, and nothing happens. Returns the parts it was done for.
 */
async function closeCanceledParts(tx: Tx, c: Chargeback, shares: LossShare[], by: PayoutBy): Promise<string[]> {
  const done: string[] = [];
  const sellerPaid = sellerBears(policyOf(c), c.reason) === true;
  for (const s of shares) {
    if ((s.part.status !== "CANCELED" && s.part.status !== "REFUNDED") || s.amountCents <= 0 || s.leftCents <= 0) continue;
    const sharesFor = (cents: number) => planRefund([s.part], lostAsRefund(s.part, cents)).parts[0];
    const all = sharesFor(leftWithTax(s.part));
    const isAll = s.amountCents >= s.leftCents;
    const lost = isAll ? all : sharesFor(s.amountCents);
    if (!all || !lost) continue;
    // What an earlier dispute on this part already gave back.
    const before = await tx.marketLedgerEntry.groupBy({ by: ["account"], where: { subOrderId: s.subOrderId, journalId: { startsWith: "chargeback:", contains: ":canceled-part:" } }, _sum: { amountCents: true } });
    const given = (account: string) => before.find((b) => b.account === account)?._sum.amountCents ?? 0;
    const feeLeft = all.feeCents - given("PLATFORM_REVENUE");
    const discountLeft = all.discountCents + given("DISCOUNT_EXPENSE");
    const entries = canceledPartEntries({ orderId: c.orderId, disputeId: c.stripeDisputeId }, {
      subOrderId: s.subOrderId, sellerId: s.sellerId, sellerPaid, owedCents: await owedOn(tx, s.subOrderId), sellerCents: lost.sellerCents, isAll,
      feeCents: isAll ? feeLeft : Math.min(lost.feeCents, feeLeft), discountCents: isAll ? discountLeft : Math.min(lost.discountCents, discountLeft),
    });
    if (entries.length === 0) continue;
    await postJournal({ journalId: canceledPartJournal(c.id) + s.subOrderId, simulated: c.simulated, entries }, { tx, actor: actorOf(by) });
    done.push(s.subOrderId);
  }
  return done;
}

/** The dispute was won after all, so what closeCanceledParts() did is undone too, and the part waits for its refund again. */
async function reopenCanceledParts(tx: Tx, c: Chargeback, by: PayoutBy): Promise<void> {
  for (const s of c.order.subOrders) {
    const journalId = canceledPartJournal(c.id) + s.id;
    const rows = await tx.marketLedgerEntry.findMany({ where: { journalId }, orderBy: { id: "asc" }, select: { account: true, amountCents: true, orderId: true, subOrderId: true, sellerId: true, stripeRef: true } });
    if (rows.length === 0) continue;
    await postJournal({ journalId: journalId + ":late_win", simulated: c.simulated, entries: rows.map((r) => ({ ...r, amountCents: 0 - r.amountCents, type: "DISPUTE_REINSTATEMENT" as const, memo: "Dispute won after a loss" })) }, { tx, actor: actorOf(by) });
  }
}

/**
 * The loss goes into the ledger: the seller's share comes off what they're owed and we carry the
 * rest. Sales tax isn't touched (S9). Then it's taken back in the owner's order: the reserve,
 * what we sent them, and whatever is left stays owed (OD11). Only here and once.
 */
async function bookLoss(id: string, by: PayoutBy): Promise<void> {
  await locked(id, async (tx, c) => {
    const lossCents = takenCents(c);
    const policy = policyOf(c);
    if (stageOf(c.stripeStatus) !== "lost" || c.lostAt || lossCents <= 0 || c.allocations.length === 0) return;
    if (sellerBears(policy, c.reason) === null || policy["disputes.reversalTiming"] === null) return;
    // A payout or refund whose end we don't know yet changes what the seller owes. The next run looks again.
    if ((await payoutsMoving(tx, c.orderId)) || (await tx.marketRefund.count({ where: { orderId: c.orderId, status: "PENDING" } })) > 0) return;
    const now = new Date();
    const shares = await sharesOf(tx, c, lossCents);
    await postJournal({ journalId: "chargeback:" + id + ":lost", simulated: c.simulated, entries: lossEntries({ orderId: c.orderId, disputeId: c.stripeDisputeId }, shares) }, { tx, actor: actorOf(by) });
    const canceledParts = await closeCanceledParts(tx, c, shares, by);
    const lines = shares.flatMap((s) => planRefund([s.part], lostAsRefund(s.part, Math.min(s.amountCents, s.leftCents))).parts.flatMap((p) => p.lines)).sort((x, y) => (x.lineId < y.lineId ? -1 : 1));
    for (const l of lines) if (l.commissionCents > 0) await reverseLineCommission(tx, { lineId: l.lineId, refundId: id, amountCents: l.commissionCents }, actorOf(by), now);
    let reserveCents = 0;
    for (const s of shares) {
      await tx.marketChargebackAllocation.updateMany({ where: { chargebackId: id, subOrderId: s.subOrderId }, data: { amountCents: s.amountCents, sellerShareCents: s.sellerShareCents } });
      if (s.sellerShareCents > 0) reserveCents += (await planTakeBack(tx, { orderId: c.orderId, subOrderId: s.subOrderId, cents: s.sellerShareCents, cause: { chargebackId: id } }, by)).reserveCents;
    }
    await tx.marketChargeback.update({ where: { id }, data: { lostAt: now } });
    await releaseHolds(tx, c, "We lost the dispute, and it's in the ledger.", "system", now);
    const sellerCents = shares.reduce((n, s) => n + s.sellerShareCents, 0);
    await marketAuditTx(tx, "market.chargeback.lost", { ...audited(by), resource: "MarketChargeback", resourceId: id, metadata: { ...chargebackFacts(c), lossCents, sellerCents, platformCents: lossCents - sellerCents, feeCents: c.feeCents, reserveCents, shares: shares.map(({ subOrderId, sellerId, amountCents, sellerShareCents }) => ({ subOrderId, sellerId, amountCents, sellerShareCents })), lossBearer: policy["disputes.lossBearer"], decision: c.decision, ...(canceledParts.length > 0 ? { canceledParts } : {}) } });
    await noticeSellers(tx, await loadChargeback(tx, id), "LOST", now);
    await noticeAdmins(tx, id, c.decision === "ACCEPT" ? "A bank dispute was accepted" : "We lost a bank dispute", "The bank kept " + formatCents(lossCents) + ". The seller pays " + formatCents(sellerCents) + " of it and we carry " + formatCents(lossCents - sellerCents) + ", plus Stripe's fee." + (canceledParts.length > 0 ? " Part of this order was canceled, so what the seller earned on it and our fee were taken back too." : ""));
  });
}

/** Only when the owner chose to take money back as soon as a dispute opens. What still sits with us isn't counted twice. */
async function takeBackEarly(id: string, by: PayoutBy): Promise<void> {
  await locked(id, async (tx, c) => {
    if (c.closedAt || c.isInquiry || c.withdrawnCents <= 0 || sellerBears(policyOf(c), c.reason) !== true || (await payoutsMoving(tx, c.orderId))) return;
    if (await tx.marketTransferReversal.findFirst({ where: { chargebackId: id }, select: { id: true } })) return;
    for (const s of await sharesOf(tx, c, c.amountCents)) if (s.sellerShareCents > 0) await planTakeBack(tx, { orderId: c.orderId, subOrderId: s.subOrderId, cents: s.sellerShareCents, cause: { chargebackId: id }, ahead: true }, by);
  });
}

/** Won after a loss. The loss stays in the ledger and a second journal undoes it, once the bank's money is really back. */
async function bookLateWin(id: string, by: PayoutBy): Promise<void> {
  await locked(id, async (tx, c) => {
    if (stageOf(c.stripeStatus) !== "won" || !c.lostAt || c.lateWinAt || takenCents(c) > 0) return;
    const now = new Date();
    const shares = c.allocations.map((a) => ({ subOrderId: a.subOrderId, amountCents: a.amountCents, sellerShareCents: a.sellerShareCents, sellerId: c.order.subOrders.find((s) => s.id === a.subOrderId)!.sellerId }));
    await postJournal({ journalId: "chargeback:" + id + ":late_win", simulated: c.simulated, entries: lateWinEntries({ orderId: c.orderId, disputeId: c.stripeDisputeId }, shares) }, { tx, actor: actorOf(by) });
    await reopenCanceledParts(tx, c, by);
    const lineIds = c.order.subOrders.flatMap((s) => s.lines.map((l) => l.id)).sort();
    let unclear = 0;
    for (const lineId of lineIds) if ((await restoreLineCommission(tx, { lineId, chargebackId: id }, actorOf(by))) === "unclear") unclear += 1;
    await tx.marketChargeback.update({ where: { id }, data: { lateWinAt: now } });
    await marketAuditTx(tx, "market.chargeback.late_win", { ...audited(by), resource: "MarketChargeback", resourceId: id, metadata: { ...chargebackFacts(c), wonCents: shares.reduce((n, s) => n + s.amountCents, 0), sellerCents: shares.reduce((n, s) => n + s.sellerShareCents, 0), commissionUnclear: unclear } });
    await noticeSellers(tx, c, "LATE_WIN", now);
    await noticeAdmins(tx, id, "We won a dispute we had lost", "The bank gave back " + formatCents(c.reinstatedCents) + ", and the seller's share is back in their earnings." + (unclear > 0 ? " An affiliate's commission on this order was paid or changed since the loss, so we didn't give it back. Check it by hand." : ""));
  });
}

/** Once Stripe has answered about every reversal, says how much came back. */
async function finishRecovery(id: string, by: PayoutBy): Promise<void> {
  await locked(id, async (tx, c) => {
    if (!c.lostAt || c.recoveredAt) return;
    const reversals = await tx.marketTransferReversal.findMany({ where: { chargebackId: id }, select: { status: true, amountCents: true } });
    if (reversals.some((r) => r.status === "PENDING")) return;
    await tx.marketChargeback.update({ where: { id }, data: { recoveredAt: new Date() } });
    const sellerCents = c.allocations.reduce((n, a) => n + a.sellerShareCents, 0);
    if (sellerCents === 0 || c.lateWinAt) return;
    const reserve = await tx.marketLedgerEntry.aggregate({ where: { orderId: c.orderId, account: "SELLER_RESERVE", journalId: { endsWith: ":used:chargeback:" + id } }, _sum: { amountCents: true } });
    await marketAuditTx(tx, "market.chargeback.recovered", { ...audited(by), resource: "MarketChargeback", resourceId: id, metadata: { ...chargebackFacts(c), sellerCents, reserveCents: reserve._sum.amountCents ?? 0, reversedCents: reversals.filter((r) => r.status === "SENT").reduce((n, r) => n + r.amountCents, 0) } });
  });
}

/** Admins hear about a new reason once. Money that's on its way back is normal for a while, so that only shows in the queue. */
async function noteAttention(id: string): Promise<void> {
  await locked(id, async (tx, c) => {
    const lossBooked = c.lostAt ? c.allocations.reduce((n, a) => n + a.amountCents, 0) : 0;
    const now: Attention | null = attentionFor({ status: c.stripeStatus, sellers: c.order.subOrders.length, allocated: c.allocations.length > 0, lost: c.lostAt !== null, lateWin: c.lateWinAt !== null, policy: policyOf(c), lossBooked, withdrawnCents: c.withdrawnCents, reinstatedCents: c.reinstatedCents, feeCents: c.feeCents });
    if (now === c.attention) return;
    await tx.marketChargeback.update({ where: { id }, data: { attention: now } });
    if (now && now !== "money") await noticeAdmins(tx, id, "A bank dispute needs you", attentionText(now)!);
  });
}

// ---- Every day ----

/** Still open, or something about the money isn't finished. */
const unfinished: Prisma.MarketChargebackWhereInput = {
  OR: [
    { closedAt: null }, { attention: { not: null } }, { stripeStatus: { notIn: CLOSED_STATUSES } }, { stripeStatus: "lost", lostAt: null }, { lostAt: { not: null }, recoveredAt: null },
    { stripeStatus: "won", lostAt: { not: null }, lateWinAt: null }, { reversals: { some: { status: "PENDING" } } },
  ],
};

export interface SyncReport {
  /** Ours, brought up to date. */
  synced: number;
  failed: number;
  /** Disputes about an order that whoever pressed the button bought or sold. The daily run reads those. */
  own: number;
  /** Ran out of time. The next run goes on. */
  more: boolean;
}

/** A dispute can be won long after it was lost, so this looks back further than a dispute usually takes. */
const LOOK_BACK_DAYS = 180;

/** Reads every dispute that could be ours from Stripe. A backstop for events that never came, and the only way in on a site without a webhook. */
export async function syncAllChargebacks(loadGateway: () => Promise<StripeGateway>, opts: { by?: PayoutBy; budgetMs?: number; now?: Date } = {}): Promise<SyncReport> {
  const { by = "system", budgetMs = 40_000, now = new Date() } = opts;
  const stopAt = Date.now() + budgetMs;
  const report: SyncReport = { synced: 0, failed: 0, own: 0, more: false };
  // No sale yet means no dispute of ours, so Stripe isn't asked at all.
  if (!(await db.marketPayment.findFirst({ where: { stripeChargeId: { not: null } }, select: { id: true } }))) return report;
  const gateway = await loadGateway();
  const simulated = gateway.kind === "simulated";
  const done = new Set<string>();
  const userId = by === "system" ? null : by.actor.id;
  const isOwn = async (chargeId: string | null) => userId != null && chargeId !== null && (await db.marketPayment.findFirst({ where: { stripeChargeId: chargeId, order: ordersOfParty(userId) }, select: { id: true } })) !== null;
  const one = async (disputeId: string, chargeId: string | null): Promise<boolean> => {
    if (done.has(disputeId)) return true;
    if (Date.now() > stopAt) return !(report.more = true);
    done.add(disputeId);
    if (await isOwn(chargeId)) {
      report.own += 1;
      return true;
    }
    try {
      if ((await syncChargeback(gateway, disputeId, { by })).state === "synced") report.synced += 1;
    } catch (err) {
      report.failed += 1;
      console.error("[market] dispute not synced:", disputeId, errorKind(err));
    }
    return true;
  };
  for (const c of await db.marketChargeback.findMany({ where: { simulated, ...unfinished }, orderBy: [{ evidenceDueAt: { sort: "asc", nulls: "last" } }, { id: "asc" }], select: { stripeDisputeId: true, stripeChargeId: true } })) if (!(await one(c.stripeDisputeId, c.stripeChargeId))) return report;
  const createdFrom = Math.floor(now.getTime() / 1000) - LOOK_BACK_DAYS * 86_400;
  let startingAfter: string | undefined;
  for (;;) {
    const page = await gateway.listDisputes({ createdFrom, limit: 100, startingAfter });
    for (const d of page.data) if (!(await one(d.id, d.chargeId))) return report;
    if (!page.hasMore || page.data.length === 0) return report;
    startingAfter = page.data[page.data.length - 1].id;
  }
}

/** Warns admins at the owner's margin and again a day before Stripe's date (OD12). Each once. Asks Stripe for nothing. */
export async function alertChargebackDeadlines(now: Date = new Date()): Promise<number> {
  const open = await db.marketChargeback.findMany({ where: { stripeStatus: { in: RESPOND_STATUSES }, evidenceSubmittedAt: null, evidenceDueAt: { gt: now } }, select: { id: true } });
  let sent = 0;
  for (const { id } of open) {
    await locked(id, async (tx, c) => {
      const policy = await fillPolicy(tx, policyOf(c));
      const buffer = policy["disputes.submitBufferHours"];
      const due = alertsDue(c, typeof buffer === "number" ? buffer : null, now);
      if (!due.buffer && !due.day) return;
      await tx.marketChargeback.update({ where: { id }, data: { ...(due.buffer ? { bufferAlertedAt: now } : {}), ...(due.day ? { dueAlertedAt: now } : {}) } });
      const hours = Math.max(1, Math.floor((c.evidenceDueAt!.getTime() - now.getTime()) / HOUR_MS));
      await noticeAdmins(tx, id, due.day ? "Less than a day left to answer a dispute" : "A dispute needs its answer now", "Stripe stops taking evidence for a dispute of " + formatCents(c.amountCents) + " in about " + hours + (hours === 1 ? " hour" : " hours") + ". Without an answer it's lost.");
      sent += 1;
    });
  }
  return sent;
}
