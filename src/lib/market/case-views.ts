// What buyers and sellers see of a case, picked field by field. A seller sees the buyer's display
// name and nothing else about them. Notes meant for admins never leave the database here.
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { CASE_KINDS, FINISHED, allowedActions, canMessage, checkOpen, isOverdue, kindFits, type CaseAction, type CaseKind, type CaseSnapshot } from "./case-core";
import { caseAmounts, lineFacts, loadCaseLines, loadCasePolicy } from "./cases";
import { casePayout } from "./case-payout";
import { findOpenChargeback } from "./chargeback-check";
import { latestProtection } from "./documents";
import { hasSellerRole } from "./seller-rules";

export const CASES_PER_PAGE = 20;
export type CasesView = "open" | "all";

const unfinished: Prisma.MarketCaseWhereInput = { status: { notIn: [...FINISHED] } };
const THEIR_NAME = "The buyer";

async function listCases(where: Prisma.MarketCaseWhereInput, page: number) {
  const [total, rows] = await Promise.all([
    db.marketCase.count({ where }),
    db.marketCase.findMany({
      where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (page - 1) * CASES_PER_PAGE, take: CASES_PER_PAGE,
      select: { id: true, kind: true, status: true, quantity: true, requestedCents: true, sellerDueAt: true, simulated: true, createdAt: true, line: { select: { titleSnapshot: true } }, seller: { select: { displayName: true } }, buyer: { select: { name: true } } },
    }),
  ]);
  return {
    total, pages: Math.max(1, Math.ceil(total / CASES_PER_PAGE)),
    cases: rows.map(({ line, seller, buyer, createdAt, sellerDueAt, ...c }) => ({ ...c, title: line.titleSnapshot, shop: seller.displayName, buyer: buyer.name ?? THEIR_NAME, createdAt: createdAt.toISOString(), sellerDueAt: c.status === "OPEN" ? sellerDueAt?.toISOString() ?? null : null })),
  };
}
export type CaseList = Awaited<ReturnType<typeof listCases>>;

export const loadBuyerCases = (buyerId: string, page: number) => listCases({ buyerId }, page);
export async function loadSellerCases(sellerId: string, view: CasesView, page: number) {
  const [list, openCount] = await Promise.all([listCases({ sellerId, ...(view === "open" ? unfinished : {}) }, page), db.marketCase.count({ where: { sellerId, ...unfinished } })]);
  return { ...list, openCount };
}

/** Null when this person isn't on that side of the case. */
export async function loadCase(id: string, who: { side: "BUYER" | "SELLER"; userId: string }, now: Date = new Date()) {
  const c = await db.marketCase.findFirst({
    where: { id, ...(who.side === "BUYER" ? { buyerId: who.userId } : { buyerId: { not: who.userId }, seller: { members: { some: { userId: who.userId } } } }) },
    select: {
      id: true, orderId: true, subOrderId: true, sellerId: true, kind: true, status: true, quantity: true, buyerStatement: true, requestedCents: true, policySnapshot: true, sellerDueAt: true,
      proposedOutcome: true, proposedCents: true, escalatedAt: true, returnCarrier: true, returnTracking: true, returnReceivedAt: true, outcome: true, resolvedCents: true, resolvedAt: true, simulated: true, createdAt: true, protectionDocumentId: true,
      line: { select: { titleSnapshot: true, quantity: true } },
      buyer: { select: { name: true } },
      seller: { select: { displayName: true, isTest: true, status: true, members: { where: { userId: who.userId }, select: { role: true } } } },
      messages: { where: { adminOnly: false }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, authorRole: true, body: true, createdAt: true } },
      // The outcome and its reason, and nothing about who decided it.
      decisions: { where: { executedAt: { not: null } }, select: { reason: true } },
    },
  });
  if (!c) return null;
  const { outcome, resolvedCents, resolvedAt, decisions, line, buyer, seller, messages, policySnapshot, protectionDocumentId, ...rest } = c;
  const snapshot = policySnapshot as unknown as CaseSnapshot;
  const buyerName = buyer.name ?? THEIR_NAME;
  const active = who.side === "BUYER" || seller.status === "ACTIVE" || seller.status === "SUSPENDED";
  const canAnswer = who.side === "BUYER" || (active && hasSellerRole(seller.members[0].role, "MANAGER"));
  const actions: CaseAction[] = canAnswer ? allowedActions(c, who.side, now) : [];
  return {
    ...rest,
    sellerDueAt: c.status === "OPEN" ? c.sellerDueAt?.toISOString() ?? null : null,
    overdue: isOverdue(c, now),
    escalatedAt: c.escalatedAt?.toISOString() ?? null,
    returnReceivedAt: c.returnReceivedAt?.toISOString() ?? null,
    createdAt: c.createdAt.toISOString(),
    resolution: outcome && { outcome, cents: resolvedCents, at: resolvedAt?.toISOString() ?? null, reason: decisions[0]?.reason ?? "" },
    title: line.titleSnapshot, lineQuantity: line.quantity, shop: seller.displayName, isTest: seller.isTest, buyerName,
    returns: snapshot.returns,
    /** Whether the page may mention buyer protection. */
    protection: protectionDocumentId !== null && (await latestProtection()) !== null,
    /** Only the seller hears about their own money. */
    payout: who.side === "SELLER" ? await casePayout(db, c.subOrderId) : null,
    actions, canAnswer, canMessage: active && canMessage(c.status),
    messages: messages.map((m) => ({ id: m.id, role: m.authorRole, body: m.body, createdAt: m.createdAt.toISOString() })),
  };
}
export type CaseView = NonNullable<Awaited<ReturnType<typeof loadCase>>>;

/** Everything on one order that a case could be opened for, and why not where it can't. Null when the order isn't theirs. */
export async function loadCaseForm(orderId: string, buyerId: string, now: Date = new Date()) {
  const lines = await loadCaseLines(db, { orderId, buyerId });
  if (lines.length === 0) return null;
  const [policy, dispute, protection, ownTeams] = await Promise.all([
    loadCasePolicy(), findOpenChargeback(db, orderId), latestProtection(),
    db.seller.findMany({ where: { id: { in: lines.map((l) => l.subOrder.sellerId) }, OR: [{ ownerUserId: buyerId }, { members: { some: { userId: buyerId } } }] }, select: { id: true } }),
  ]);
  const own = new Set(ownTeams.map((s) => s.id));
  return {
    orderId, protection: protection !== null, sellerResponseHours: policy.sellerResponseHours,
    lines: lines.map((l) => {
      const facts = lineFacts(l, dispute !== null);
      return {
        id: l.id, title: l.titleSnapshot, quantity: l.quantity, shop: l.subOrder.seller.displayName, openCaseId: l.cases[0]?.id ?? null,
        kinds: CASE_KINDS.filter((k) => kindFits(k, l.type)).map((kind) => {
          const check = checkOpen(kind, facts, policy, now);
          const problem = own.has(l.subOrder.sellerId) ? "You're on the team that sold this, so you can't open a case on it." : check.ok ? null : check.message;
          const cap = kind === "RETURN" ? null : policy.protection?.claimCap ?? null;
          return { kind, problem, amounts: Array.from({ length: problem ? 0 : Math.min(l.quantity, 100) }, (_, i) => caseAmounts(l, kind, i + 1, cap)) };
        }),
      };
    }),
  };
}
export type CaseForm = NonNullable<Awaited<ReturnType<typeof loadCaseForm>>>;

/** For the order pages: the cases on an order, or on one seller's part of it. */
export async function loadOrderCases(where: { orderId: string; buyerId: string } | { subOrderId: string }) {
  const rows = await db.marketCase.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true, status: true, line: { select: { titleSnapshot: true } } } });
  return rows.map((c) => ({ id: c.id, status: c.status, title: c.line.titleSnapshot }));
}
export type OrderCases = Awaited<ReturnType<typeof loadOrderCases>>;
export type { CaseKind };
