// What admins see of buyer cases: the queue, and everything about one case.
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { FINISHED, HOUR_MS, isOverdue, type CaseSnapshot, type CaseStatus } from "./case-core";
import { checkReturn, decisionState, suggestDecision } from "./case-decision-core";
import { loadForDecision, recommendProblem, refuseOwn } from "./case-decisions";
import { ofDecision, progressOf } from "./refund-pieces";
import { reserveLeft } from "./reserve-core";
import { owedOn } from "./transfers";

export const ADMIN_CASES_PER_PAGE = 25;
export const CASE_VIEWS = ["waiting", "open", "all"] as const;
export type AdminCasesView = (typeof CASE_VIEWS)[number];
export const DEADLINES = ["overdue", "soon"] as const;
export type CaseDeadline = (typeof DEADLINES)[number];
/** "Soon" is the next day. */
const SOON_MS = 24 * HOUR_MS;

const unfinished: Prisma.MarketCaseWhereInput = { status: { notIn: [...FINISHED] } };

/** Cases somebody on our side has to act on. The sidebar badge counts the same ones. */
export const needsAdmin = (now: Date): Prisma.MarketCaseWhereInput => ({
  AND: [unfinished, { OR: [
    { status: { in: ["ESCALATED", "RETURN_RECEIVED"] } },
    { status: "SELLER_RESPONDED", proposedOutcome: { in: ["REFUND_FULL", "REFUND_PARTIAL"] } },
    { status: "OPEN", sellerDueAt: { lte: now } },
    // Recommended, being carried out, or failed.
    { decisions: { some: {} } },
  ] }],
});

export async function loadAdminCases(a: { view: AdminCasesView; status: CaseStatus | null; deadline: CaseDeadline | null; page: number }, now: Date = new Date()) {
  const filters: Prisma.MarketCaseWhereInput[] = [];
  if (a.view === "waiting") filters.push(needsAdmin(now));
  if (a.view === "open") filters.push(unfinished);
  if (a.status) filters.push({ status: a.status });
  // Only a case the seller hasn't answered has a deadline.
  if (a.deadline) filters.push({ status: "OPEN", sellerDueAt: a.deadline === "overdue" ? { lte: now } : { gt: now, lte: new Date(now.getTime() + SOON_MS) } });
  const where = { AND: filters };
  const [total, waitingCount, rows] = await Promise.all([
    db.marketCase.count({ where }),
    db.marketCase.count({ where: needsAdmin(now) }),
    db.marketCase.findMany({
      where, orderBy: a.view === "all" ? [{ createdAt: "desc" }, { id: "desc" }] : [{ sellerDueAt: { sort: "asc", nulls: "last" } }, { createdAt: "asc" }, { id: "asc" }],
      skip: (a.page - 1) * ADMIN_CASES_PER_PAGE, take: ADMIN_CASES_PER_PAGE,
      select: {
        id: true, kind: true, status: true, quantity: true, requestedCents: true, sellerDueAt: true, simulated: true, createdAt: true, line: { select: { titleSnapshot: true } }, seller: { select: { displayName: true } },
        buyer: { select: { name: true, email: true } }, decisions: { orderBy: { seq: "desc" }, take: 1, select: { seq: true, approvedAt: true, executedAt: true, failure: true } },
      },
    }),
  ]);
  return {
    total, waitingCount, pages: Math.max(1, Math.ceil(total / ADMIN_CASES_PER_PAGE)),
    cases: rows.map(({ line, seller, buyer, decisions: [last], ...c }) => ({
      ...c, title: line.titleSnapshot, shop: seller.displayName, buyer: buyer.name ?? buyer.email, createdAt: c.createdAt.toISOString(),
      sellerDueAt: c.status === "OPEN" ? c.sellerDueAt?.toISOString() ?? null : null, overdue: isOverdue(c, now), decision: last ? stateOf(c, last, last.seq) : null,
    })),
  };
}
/** While a case is open again after its refund bounced, what was carried out before isn't done. */
const stateOf = (c: { status: CaseStatus }, d: Parameters<typeof decisionState>[0], latestSeq: number) => decisionState(FINISHED.includes(c.status) ? d : { ...d, executedAt: null }, latestSeq);

export type AdminCases = Awaited<ReturnType<typeof loadAdminCases>>;

/** Null when there's no such case. Refuses an admin who is the buyer or on the seller's team: admin notes are in it. */
export async function loadAdminCase(id: string, viewer: { id: string }, now: Date = new Date()) {
  if (!(await db.marketCase.findUnique({ where: { id }, select: { id: true } }))) return null;
  const l = await loadForDecision(db, id);
  const { c, line, part } = l;
  refuseOwn(c, viewer.id);
  const [people, messages, transfers, reserve, holds, entries, history, orders, owedCents, problem] = await Promise.all([
    db.user.findMany({ where: { id: { in: [c.buyerId, ...c.decisions.flatMap((d) => [d.recommendedBy, ...(d.approvedBy ? [d.approvedBy] : [])])] } }, select: { id: true, name: true, email: true } }),
    db.marketCaseMessage.findMany({ where: { caseId: id }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] }),
    db.marketTransfer.findMany({ where: { subOrderId: c.subOrderId, status: { not: "FAILED" } }, select: { status: true, amountCents: true, reversedCents: true } }),
    db.marketSellerReserve.findUnique({ where: { subOrderId: c.subOrderId } }),
    db.marketPayoutHold.findMany({ where: { subOrderId: c.subOrderId, releasedAt: null }, orderBy: { placedAt: "asc" }, select: { id: true, reason: true, refId: true } }),
    db.marketLedgerEntry.findMany({ where: { subOrderId: c.subOrderId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, journalId: true, account: true, amountCents: true, createdAt: true } }),
    db.marketCase.groupBy({ by: ["status", "outcome"], where: { sellerId: c.sellerId, id: { not: id } }, _count: { _all: true } }),
    db.marketSubOrder.count({ where: { sellerId: c.sellerId, order: { paidAt: { not: null } } } }),
    owedOn(db, c.subOrderId),
    recommendProblem(db, l, viewer.id, now),
  ]);
  const authors = await db.user.findMany({ where: { id: { in: messages.flatMap((m) => (m.authorRole === "ADMIN" && m.authorUserId ? [m.authorUserId] : [])) } }, select: { id: true, name: true, email: true } });
  const names = new Map([...people, ...authors].map((u) => [u.id, u.name ?? u.email]));
  const nameOf = (userId: string | null) => (userId && names.get(userId)) ?? "Somebody who left";
  const buyer = people.find((u) => u.id === c.buyerId)!;
  const latestSeq = c.decisions.at(-1)?.seq ?? 0;
  const snapshot = c.policySnapshot as unknown as CaseSnapshot;
  const seller = await db.seller.findUniqueOrThrow({ where: { id: c.sellerId }, select: { displayName: true, tier: true, status: true } });
  const past = (match: (h: (typeof history)[number]) => boolean) => history.filter(match).reduce((n, h) => n + h._count._all, 0);
  const iso = (d: Date | null) => d?.toISOString() ?? null;
  // Settled with this refund, and the bank sent it back afterwards. When somebody closed the case by hand, the decision has a failure.
  const settledWith = c.decisions.find((d) => d.executedAt !== null && d.failure === null);
  const cameBackLater = settledWith ? progressOf(l.refunds, settledWith).unsent.reduce((n, u) => n + u.refund.amountCents, 0) : 0;
  const returned = checkReturn(c, "REFUND_FULL", null);
  return {
    id: c.id, orderId: c.orderId, subOrderId: c.subOrderId, sellerId: c.sellerId, kind: c.kind, status: c.status, quantity: c.quantity, buyerStatement: c.buyerStatement, requestedCents: c.requestedCents, simulated: c.simulated,
    proposedOutcome: c.proposedOutcome, proposedCents: c.proposedCents, outcome: c.outcome, resolvedCents: c.resolvedCents, resolvedAt: iso(c.resolvedAt), createdAt: c.createdAt.toISOString(),
    sellerDueAt: c.status === "OPEN" ? iso(c.sellerDueAt) : null, overdue: isOverdue(c, now), returnCarrier: c.returnCarrier, returnTracking: c.returnTracking, returnReceivedAt: iso(c.returnReceivedAt), returns: snapshot.returns,
    buyer: { name: buyer.name, email: buyer.email }, shop: seller.displayName,
    line: { title: line.titleSnapshot, quantity: line.quantity, paidCents: line.grossCents - line.discountCents, refundedCents: line.refundedCents },
    part: { status: part.status, carrier: part.carrier, trackingNumber: part.trackingNumber, shippedAt: iso(part.shippedAt), deliveredAt: iso(part.deliveredAt) },
    messages: messages.map((m) => ({ id: m.id, role: m.authorRole, adminOnly: m.adminOnly, author: m.authorRole === "ADMIN" ? nameOf(m.authorUserId) : null, body: m.body, createdAt: m.createdAt.toISOString() })),
    history: {
      tier: seller.tier, status: seller.status, orders, cases: past(() => true), open: past((h) => !FINISHED.includes(h.status)),
      refunded: past((h) => h.outcome === "REFUND_FULL" || h.outcome === "REFUND_PARTIAL"), declined: past((h) => h.outcome === "NO_REFUND"),
    },
    money: {
      reserveCents: reserve ? reserveLeft(reserve) : 0, owedCents,
      sentCents: transfers.filter((t) => t.status === "SENT").reduce((n, t) => n + t.amountCents - t.reversedCents, 0), pendingCents: transfers.filter((t) => t.status === "PENDING").reduce((n, t) => n + t.amountCents, 0),
      holds: holds.map((h) => ({ id: h.id, reason: h.reason, thisCase: h.reason === "CASE" && h.refId === c.id })),
    },
    ledger: entries.map((e) => ({ ...e, createdAt: e.createdAt.toISOString() })),
    decisions: [...c.decisions].reverse().map((d) => ({
      id: d.id, state: stateOf(c, d, latestSeq), outcome: d.outcome, amountCents: d.amountCents, reason: d.reason, returnOverrideReason: d.returnOverrideReason, recommendedBy: nameOf(d.recommendedBy), createdAt: d.createdAt.toISOString(),
      approvedBy: d.approvedBy && nameOf(d.approvedBy), approvedAt: iso(d.approvedAt), refundCents: d.approvedRefundCents, platformCents: d.approvedPlatformCents, waiverReason: d.waiverReason, failure: d.failure,
      refundStatus: ofDecision(l.refunds, d.refundNonce).at(-1)?.status ?? null,
      /** The refund took two and some of it didn't get to the buyer. A Super Admin can send the rest. */
      rest: l.partSent?.decisionId === d.id ? { sentCents: l.partSent.sentCents, leftCents: l.partSent.leftCents, cameBack: l.partSent.cameBack !== null, why: progressOf(l.refunds, d).unsent.map((u) => u.refund.failure).find((f) => f !== null) ?? null } : null,
    })),
    /** The bank sent the refund back. Unpaid: the case is open and the buyer is waiting. After: the case was already settled. */
    cameBack: l.unpaid ? { when: "unpaid" as const, refundCents: l.unpaid.refundCents } : cameBackLater > 0 ? { when: "after" as const, refundCents: cameBackLater } : null,
    /** What this admin can do. The server checks all of it again. */
    decide: {
      problem, fullCents: l.fullCents,
      /** The refund that came back, with its amount before tax. It's the only thing that can be decided. */
      sendAgain: l.unpaid && { outcome: l.unpaid.outcome, cents: l.unpaid.cents },
      /** Why a refund has to wait for the item, or null. An admin can say why it shouldn't. */
      returnProblem: returned.ok || l.unpaid ? null : returned.message,
      suggestion: l.unpaid ? { outcome: l.unpaid.outcome, cents: null } : suggestDecision(c, { proposedCents: c.proposedCents, fullCents: l.fullCents, restockingFeeBps: snapshot.returns?.restockingFeeBps ?? 0 }),
    },
  };
}
export type AdminCase = NonNullable<Awaited<ReturnType<typeof loadAdminCase>>>;
