// What admins, sellers and buyers see of bank disputes. The seller's version is picked field by
// field: nothing about the buyer or their card is in it (G18). What a buyer is
// told is in chargeback-check.ts.
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { isOwnDispute, ownOrders } from "./chargeback-actions";
import { CLOSED_STATUSES, DISPUTE_POLICIES, RESPOND_STATUSES, checkAnswer, isClosed, stageOf } from "./chargeback-core";
import { policyOf } from "./chargebacks";
import { draftOf, evidenceLength } from "./evidence";
import { reserveLeft } from "./reserve-core";
import { owedOn } from "./transfers";

export const CHARGEBACKS_PER_PAGE = 25;
export const CHARGEBACK_VIEWS = ["waiting", "open", "all"] as const;
export type ChargebackListView = (typeof CHARGEBACK_VIEWS)[number];

const iso = (d: Date | null) => d?.toISOString() ?? null;

/** Disputes somebody on our side has to act on. The sidebar badge counts these and the fraud warnings nobody has looked at. */
export const needsAdmin: Prisma.MarketChargebackWhereInput = { OR: [{ attention: { not: null } }, { stripeStatus: { in: RESPOND_STATUSES }, evidenceSubmittedAt: null }] };
const isOpen: Prisma.MarketChargebackWhereInput = { stripeStatus: { notIn: CLOSED_STATUSES } };

export const countChargebackWork = async (): Promise<number> => (await db.marketChargeback.count({ where: needsAdmin })) + (await db.marketFraudWarning.count({ where: { handledAt: null } }));

export async function loadAdminChargebacks(a: { view: ChargebackListView; page: number; viewerId: string }) {
  const where = a.view === "waiting" ? needsAdmin : a.view === "open" ? isOpen : {};
  const [total, waitingCount, rows, warnings] = await Promise.all([
    db.marketChargeback.count({ where }),
    db.marketChargeback.count({ where: needsAdmin }),
    db.marketChargeback.findMany({
      where, orderBy: a.view === "all" ? [{ createdAt: "desc" }, { id: "desc" }] : [{ evidenceDueAt: { sort: "asc", nulls: "last" } }, { createdAt: "asc" }, { id: "asc" }],
      skip: (a.page - 1) * CHARGEBACKS_PER_PAGE, take: CHARGEBACKS_PER_PAGE,
      select: {
        id: true, orderId: true, amountCents: true, reason: true, stripeStatus: true, isInquiry: true, evidenceDueAt: true, evidenceSubmittedAt: true, attention: true, simulated: true, createdAt: true,
        order: { select: { subOrders: { orderBy: { id: "asc" }, select: { seller: { select: { displayName: true } } } } } },
      },
    }),
    db.marketFraudWarning.findMany({ where: { handledAt: null }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 100, select: { id: true, orderId: true, fraudType: true, actionable: true, simulated: true, createdAt: true } }),
  ]);
  const own = await ownOrders(db, warnings.flatMap((w) => w.orderId ?? []), a.viewerId);
  return {
    total, waitingCount, pages: Math.max(1, Math.ceil(total / CHARGEBACKS_PER_PAGE)),
    chargebacks: rows.map(({ order, ...c }) => ({ ...c, evidenceDueAt: isClosed(c.stripeStatus) ? null : iso(c.evidenceDueAt), evidenceSubmittedAt: iso(c.evidenceSubmittedAt), createdAt: c.createdAt.toISOString(), shops: order.subOrders.map((s) => s.seller.displayName) })),
    warnings: warnings.map((w) => ({ ...w, own: w.orderId !== null && own.has(w.orderId), createdAt: w.createdAt.toISOString() })),
  };
}
export type AdminChargebacks = Awaited<ReturnType<typeof loadAdminChargebacks>>;

/** Null when there's no such dispute. `canSimulate` is for test sites. */
export async function loadAdminChargeback(id: string, viewer: { id: string }, opts: { canSimulate: boolean }, now: Date = new Date()) {
  const c = await db.marketChargeback.findUnique({
    where: { id },
    include: {
      allocations: true, reversals: { orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, status: true, amountCents: true, failure: true, createdAt: true, transfer: { select: { subOrderId: true } } } },
      order: { select: { buyer: { select: { name: true, email: true } }, totalCents: true, taxCents: true, paidAt: true, subOrders: { orderBy: { id: "asc" }, include: { seller: { select: { displayName: true } }, reserve: true, lines: { orderBy: { id: "asc" }, select: { titleSnapshot: true, quantity: true } } } } } },
    },
  });
  if (!c) return null;
  const [holds, entries, people, owed, own] = await Promise.all([
    db.marketPayoutHold.findMany({ where: { subOrder: { orderId: c.orderId }, reason: "CHARGEBACK", refId: c.stripeDisputeId, releasedAt: null }, select: { subOrderId: true } }),
    db.marketLedgerEntry.findMany({ where: { OR: [{ journalId: { startsWith: "chargeback:" + c.id + ":" } }, { journalId: { in: c.reversals.map((r) => "reversal:" + r.id) } }] }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, journalId: true, account: true, amountCents: true, memo: true, createdAt: true } }),
    db.user.findMany({ where: { id: { in: [c.decidedBy, c.submittedBy].filter((x): x is string => x !== null) } }, select: { id: true, name: true, email: true } }),
    Promise.all(c.order.subOrders.map((s) => owedOn(db, s.id))),
    isOwnDispute(db, c.orderId, viewer.id),
  ]);
  const nameOf = (userId: string | null) => { const u = people.find((p) => p.id === userId); return u ? u.name ?? u.email : userId === "stripe" ? "Somebody in Stripe" : null; };
  // Somebody who bought or sold it doesn't read what we tell the bank, or who the buyer is.
  const draft = own ? draftOf(null) : draftOf(c.evidenceDraft);
  const policy = policyOf(c);
  const answer = (action: "submit" | "accept") => { const r = checkAnswer(action, c, now); return r.ok ? null : r.message; };
  const stage = stageOf(c.stripeStatus);
  const heldParts = new Set(holds.map((h) => h.subOrderId));
  return {
    id: c.id, stripeDisputeId: c.stripeDisputeId, orderId: c.orderId, amountCents: c.amountCents, reason: c.reason, stripeStatus: c.stripeStatus, stage, isInquiry: c.isInquiry, simulated: c.simulated, attention: c.attention,
    evidenceDueAt: iso(c.evidenceDueAt), sellerDueAt: iso(c.sellerDueAt), evidenceSubmittedAt: iso(c.evidenceSubmittedAt), submittedBy: c.evidenceSubmittedAt && nameOf(c.submittedBy), decision: c.decision, decidedAt: iso(c.decidedAt), decidedBy: nameOf(c.decidedBy),
    createdAt: c.createdAt.toISOString(), closedAt: iso(c.closedAt), syncedAt: c.syncedAt.toISOString(), lostAt: iso(c.lostAt), lateWinAt: iso(c.lateWinAt), recoveredAt: iso(c.recoveredAt),
    withdrawnCents: c.withdrawnCents, reinstatedCents: c.reinstatedCents, feeCents: c.feeCents,
    order: { totalCents: c.order.totalCents, taxCents: c.order.taxCents, paidAt: iso(c.order.paidAt), buyer: own ? null : c.order.buyer },
    // Only what we'd find at Stripe under this id.
    stripeUrl: c.simulated ? null : "https://dashboard.stripe.com/disputes/" + encodeURIComponent(c.stripeDisputeId),
    allocated: c.allocations.length > 0,
    parts: c.order.subOrders.map((s, i) => {
      const share = c.allocations.find((x) => x.subOrderId === s.id);
      return {
        id: s.id, shop: s.seller.displayName, items: s.lines.map((l) => l.quantity + " x " + l.titleSnapshot).join(", "), amountCents: share?.amountCents ?? null, sellerShareCents: share?.sellerShareCents ?? null,
        owedCents: owed[i], reserveCents: s.reserve ? reserveLeft(s.reserve) : 0, held: heldParts.has(s.id), answer: draft.seller[s.id] ?? null,
      };
    }),
    reversals: c.reversals.map(({ transfer, createdAt, ...r }) => ({ ...r, createdAt: createdAt.toISOString(), shop: c.order.subOrders.find((s) => s.id === transfer.subOrderId)?.seller.displayName ?? "" })),
    ledger: entries.map((e) => ({ ...e, createdAt: e.createdAt.toISOString() })),
    evidence: { version: draft.version, fields: draft.fields, characters: evidenceLength(draft.fields) },
    policy: Object.fromEntries(DISPUTE_POLICIES.map((k) => [k, policy[k] ?? null])) as Record<(typeof DISPUTE_POLICIES)[number], string | number | boolean | null>,
    /** What can be done now. The server checks all of it again. */
    can: {
      own, submitProblem: answer("submit"), acceptProblem: answer("accept"),
      allocate: !own && c.order.subOrders.length > 1 && !c.lostAt && c.reversals.length === 0 && stage !== "won" && stage !== "dropped",
      simulate: opts.canSimulate && c.simulated ? (isClosed(c.stripeStatus) ? (stage === "lost" ? ["win" as const] : []) : c.isInquiry ? ["escalate" as const, "close_inquiry" as const] : ["win" as const, "lose" as const]) : [],
    },
  };
}
export type AdminChargeback = NonNullable<Awaited<ReturnType<typeof loadAdminChargeback>>>;

// ---- Sellers ----

/** A seller sees a dispute until somebody says it isn't about them. */
const aboutSeller = (sellerId: string): Prisma.MarketChargebackWhereInput => ({
  order: { subOrders: { some: { sellerId } } }, OR: [{ allocations: { none: {} } }, { allocations: { some: { amountCents: { gt: 0 }, subOrder: { sellerId } } } }],
});

const SELLER_SELECT = {
  id: true, amountCents: true, reason: true, stripeStatus: true, evidenceSubmittedAt: true, sellerDueAt: true, simulated: true, createdAt: true, closedAt: true, lostAt: true, lateWinAt: true, decision: true, evidenceDraft: true, allocations: { select: { subOrderId: true, amountCents: true, sellerShareCents: true } },
} satisfies Prisma.MarketChargebackSelect;
type SellerRow = Prisma.MarketChargebackGetPayload<{ select: typeof SELLER_SELECT }>;

function sellerView(c: SellerRow, part: { id: string; lines: { titleSnapshot: string; quantity: number }[] }, now: Date) {
  const share = c.allocations.find((a) => a.subOrderId === part.id);
  const stage = stageOf(c.stripeStatus);
  const waiting = stage === "respond" && !c.evidenceSubmittedAt && !c.decision;
  return {
    id: c.id, subOrderId: part.id, items: part.lines.map((l) => l.quantity + " x " + l.titleSnapshot).join(", "), reason: c.reason, stripeStatus: c.stripeStatus, answered: c.evidenceSubmittedAt !== null, simulated: c.simulated,
    createdAt: c.createdAt.toISOString(), closedAt: iso(c.closedAt),
    /** Null while we're still working out who it's about. */
    amountCents: share?.amountCents ?? null,
    /** What the seller pays. Only known once the loss is recorded. */
    paysCents: c.lostAt && !c.lateWinAt ? share?.sellerShareCents ?? 0 : null, wonBack: c.lateWinAt !== null,
    sellerDueAt: waiting ? iso(c.sellerDueAt) : null, canAnswer: waiting && c.sellerDueAt !== null && now < c.sellerDueAt,
    text: draftOf(c.evidenceDraft).seller[part.id]?.text ?? null,
  };
}
const PART_SELECT = (sellerId: string) => ({ where: { sellerId }, select: { id: true, lines: { orderBy: { id: "asc" }, select: { titleSnapshot: true, quantity: true } } } }) satisfies Prisma.MarketOrder$subOrdersArgs;

export async function loadSellerChargebacks(sellerId: string, view: "open" | "all", page: number, now: Date = new Date()) {
  const mine = aboutSeller(sellerId);
  const where: Prisma.MarketChargebackWhereInput = view === "open" ? { AND: [mine, isOpen] } : mine;
  const [total, openCount, rows] = await Promise.all([
    db.marketChargeback.count({ where }), db.marketChargeback.count({ where: { AND: [mine, isOpen] } }),
    db.marketChargeback.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (page - 1) * CHARGEBACKS_PER_PAGE, take: CHARGEBACKS_PER_PAGE, select: { ...SELLER_SELECT, order: { select: { subOrders: PART_SELECT(sellerId) } } } }),
  ]);
  return { openCount, pages: Math.max(1, Math.ceil(total / CHARGEBACKS_PER_PAGE)), chargebacks: rows.map(({ order, ...c }) => sellerView(c, order.subOrders[0], now)) };
}
export type SellerChargebacks = Awaited<ReturnType<typeof loadSellerChargebacks>>;

/** Null unless this person is on the team of a seller it's about. */
export async function loadSellerChargeback(id: string, viewer: { userId: string; sellerId?: string }, now: Date = new Date()) {
  const teams = await db.seller.findMany({
    where: { members: { some: { userId: viewer.userId } }, subOrders: { some: { order: { chargebacks: { some: { id } } } } }, ...(viewer.sellerId ? { id: viewer.sellerId } : {}) },
    orderBy: { id: "asc" }, select: { id: true, displayName: true, isTest: true, members: { where: { userId: viewer.userId }, select: { role: true } } },
  });
  for (const seller of teams) {
    const c = await db.marketChargeback.findFirst({ where: { AND: [{ id }, aboutSeller(seller.id)] }, select: { ...SELLER_SELECT, order: { select: { subOrders: PART_SELECT(seller.id) } } } });
    if (!c) continue;
    const { order, ...row } = c;
    const v = sellerView(row, order.subOrders[0], now);
    return { ...v, sellerId: seller.id, shop: seller.displayName, isTest: seller.isTest, canAnswer: v.canAnswer && seller.members[0].role !== "STAFF" };
  }
  return null;
}
export type SellerChargeback = NonNullable<Awaited<ReturnType<typeof loadSellerChargeback>>>;
