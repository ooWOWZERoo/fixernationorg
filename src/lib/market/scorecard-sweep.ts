// Overdue orders (SP-M5g): paid orders whose handling time has passed with no tracking number. They are listed for an
// admin, and nothing is canceled from the list. Canceling by itself is off unless the owner switched it on in the policy
// screen (OD21). Even then the seller is warned first, the order must still have no tracking number when the warning
// has aged, and the cancellation is the seller's own cancel path from SP-M3d: the buyer gets everything back.
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { sendTransactionalEmail } from "@/lib/email";
import { createNotification } from "@/lib/notifications";
import { siteOrigin } from "@/lib/site-origin";
import { marketAudit } from "./audit";
import { errorKind } from "./connect-errors";
import { MarketRuleError } from "./errors";
import { isMarketEnabled } from "./flags";
import { addDays } from "./fulfilment-core";
import { GOODS_PART } from "./order-changes";
import { getPolicy, getPolicyNumber } from "./policy";
import { cancelSubOrder } from "./refund";
import { OVERDUE_CANCEL_ACTOR, cancelAfterOf, cancelBlock, isOverdue, overdueSince, sweepStep } from "./scorecard-core";
import { AUTO_CANCEL_REASON, warningBody, warningSubject } from "./scorecard-text";

const PAGE_SIZE = 25;
/** How many orders one run warns about or cancels. The oldest go first, and the next run takes the rest. */
const SWEEP_LIMIT = 200;

type LoadGateway = Parameters<typeof cancelSubOrder>[1];

const CANDIDATES = { status: { in: ["PAID", "ACCEPTED"] }, trackingNumber: null, shippedAt: null, handlingDays: { not: null }, order: { paidAt: { not: null } }, ...GOODS_PART } satisfies Prisma.MarketSubOrderWhereInput;

const OPEN_HOLD = { releasedAt: null } satisfies Prisma.MarketPayoutHoldWhereInput;
const OPEN_CASE = { status: { notIn: ["RESOLVED", "WITHDRAWN"] } } satisfies Prisma.MarketCaseWhereInput;
const RUNNING_REFUND = { status: { in: ["PENDING", "PROCESSING"] } } satisfies Prisma.MarketRefundWhereInput;

const SELECT = {
  id: true, orderId: true, sellerId: true, status: true, handlingDays: true, shippedAt: true, trackingNumber: true, shippingRefundedCents: true,
  order: { select: { paidAt: true, simulated: true, subOrders: { select: { id: true, status: true, shippedAt: true } } } },
  seller: { select: { displayName: true, isTest: true, ownerUserId: true } },
  lines: { select: { titleSnapshot: true, quantity: true, refundedCents: true } },
  holds: { where: OPEN_HOLD, select: { reason: true } },
  cases: { where: OPEN_CASE, select: { id: true } },
  refunds: { where: RUNNING_REFUND, select: { id: true } },
  overdueWarning: { select: { warnedAt: true, cancelAfter: true } },
} satisfies Prisma.MarketSubOrderSelect;

type Row = Prisma.MarketSubOrderGetPayload<{ select: typeof SELECT }>;

/** The same test as isOverdue(), asked of the database. Each number of handling days in use has its own cut-off. */
async function overdueWhere(now: Date): Promise<Prisma.MarketSubOrderWhereInput> {
  const promises = await db.marketSubOrder.groupBy({ by: ["handlingDays"], where: CANDIDATES });
  return { AND: [CANDIDATES, { OR: promises.flatMap(({ handlingDays: d }) => (d === null ? [] : [{ handlingDays: d, order: { paidAt: { lt: addDays(now, -d) } } }])) }] };
}

/** The same test as blockOf(), asked of the database. */
const BLOCKED = {
  OR: [{ holds: { some: OPEN_HOLD } }, { cases: { some: OPEN_CASE } }, { refunds: { some: RUNNING_REFUND } }, { lines: { some: { refundedCents: { gt: 0 } } } }, { shippingRefundedCents: { gt: 0 } }],
} satisfies Prisma.MarketSubOrderWhereInput;

const overdueNow = (r: Row, now: Date) => isOverdue({ status: r.status, goods: true, paidAt: r.order.paidAt, handlingDays: r.handlingDays, shippedAt: r.shippedAt, trackingNumber: r.trackingNumber }, now);

const blockOf = (r: Row) =>
  cancelBlock({ underReview: r.holds.some((h) => h.reason === "SELLER_REVIEW"), openHold: r.holds.length > 0, openCase: r.cases.length > 0, refundInFlight: r.refunds.length > 0, refundedCents: r.lines.reduce((n, l) => n + l.refundedCents, r.shippingRefundedCents) });

const OLDEST_FIRST = [{ order: { paidAt: "asc" } }, { id: "asc" }] satisfies Prisma.MarketSubOrderOrderByWithRelationInput[];

// ---- The list ----

export interface OverdueRow {
  subOrderId: string;
  orderId: string;
  sellerId: string;
  shop: string;
  isTest: boolean;
  simulated: boolean;
  status: "PAID" | "ACCEPTED";
  items: string;
  paidAt: string;
  handlingDays: number;
  dueAt: string;
  /** Whole days past the handling time. */
  daysLate: number;
  /** Other sellers' parts of the same order, which move on their own. */
  otherParts: { total: number; shipped: number };
  warnedAt: string | null;
  cancelAfter: string | null;
  /** Why the sweep would leave it for a person, or null. */
  blocked: string | null;
}

export interface OverdueQueue {
  rows: OverdueRow[];
  total: number;
  page: number;
  pages: number;
  autoCancel: { on: boolean; graceHours: number | null };
}

export async function loadAutoCancel(): Promise<{ on: boolean; graceHours: number | null }> {
  const [flag, graceHours] = await Promise.all([getPolicy("sla.autoCancel"), getPolicyNumber("sla.cancelGraceHours")]);
  const on = flag.configured && flag.value === true && graceHours !== null;
  return { on, graceHours };
}

export async function loadOverdueQueue(page: number, now: Date = new Date()): Promise<OverdueQueue> {
  const where = await overdueWhere(now);
  const [total, late, autoCancel] = await Promise.all([
    db.marketSubOrder.count({ where }),
    db.marketSubOrder.findMany({ where, orderBy: OLDEST_FIRST, skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE, select: SELECT }),
    loadAutoCancel(),
  ]);
  const rows: OverdueRow[] = late.map((r) => {
    const paidAt = r.order.paidAt as Date;
    const dueAt = overdueSince({ paidAt, handlingDays: r.handlingDays as number });
    const others = r.order.subOrders.filter((s) => s.id !== r.id);
    return {
      subOrderId: r.id, orderId: r.orderId, sellerId: r.sellerId, shop: r.seller.displayName, isTest: r.seller.isTest, simulated: r.order.simulated, status: r.status as "PAID" | "ACCEPTED",
      items: r.lines.map((l) => l.titleSnapshot + (l.quantity > 1 ? " x" + l.quantity : "")).join(", "),
      paidAt: paidAt.toISOString(), handlingDays: r.handlingDays as number, dueAt: dueAt.toISOString(), daysLate: Math.max(0, Math.floor((now.getTime() - dueAt.getTime()) / 86_400_000)),
      otherParts: { total: others.length, shipped: others.filter((s) => s.shippedAt !== null).length },
      warnedAt: r.overdueWarning?.warnedAt.toISOString() ?? null, cancelAfter: r.overdueWarning?.cancelAfter.toISOString() ?? null,
      blocked: blockOf(r),
    };
  });
  return { rows, total, page, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)), autoCancel };
}

// ---- The sweep ----

export interface SweepReport {
  off: boolean;
  warned: number;
  waiting: number;
  canceled: number;
  skipped: number;
  failed: number;
  /** More orders need a warning or a cancellation than one run takes. */
  more: boolean;
}

async function warnSeller(r: Row, now: Date, graceHours: number): Promise<boolean> {
  const link = "/account/seller/orders/" + encodeURIComponent(r.id) + "?sellerId=" + encodeURIComponent(r.sellerId);
  const team = await db.sellerMember.findMany({ where: { sellerId: r.sellerId, role: { in: ["OWNER", "MANAGER"] } }, select: { userId: true, user: { select: { email: true } } } });
  const made = await db.$transaction(async (tx) => {
    // One warning per order. The unique index decides if two runs meet.
    const before = await tx.marketOverdueWarning.findUnique({ where: { subOrderId: r.id }, select: { id: true } });
    if (before) return false;
    await tx.marketOverdueWarning.create({ data: { subOrderId: r.id, warnedAt: now, cancelAfter: cancelAfterOf(now, graceHours) } });
    await tx.notification.createMany({ data: team.map((m) => ({ userId: m.userId, type: "MARKET_ORDER_OVERDUE", title: warningSubject, body: warningBody(graceHours), link })) });
    return true;
  }).catch((err: unknown) => {
    if (err && typeof err === "object" && (err as { code?: string }).code === "P2002") return false;
    throw err;
  });
  if (!made) return false;
  for (const m of team) {
    try {
      await sendTransactionalEmail({ to: m.user.email, subject: warningSubject, text: warningBody(graceHours) + "\n\n" + siteOrigin() + link, html: "<p>" + warningBody(graceHours) + '</p><p><a href="' + siteOrigin() + link + '">Open the order</a></p>' });
    } catch (err) {
      console.error("[market] overdue warning email failed:", errorKind(err));
    }
  }
  return true;
}

const LEFT_ALONE = "not_overdue_now";

/**
 * Cancels one overdue order through the seller's own cancel path, and only if it may still be canceled when this runs. All
 * of it is read again under the order's lock, in the transaction that cancels it. So a tracking number, a buyer case, a
 * hold or a refund that arrived after the list was read stops it.
 */
export async function cancelIfStillOverdue(a: { subOrderId: string; sellerId: string; now: Date; loadGateway?: LoadGateway }): Promise<"canceled" | "skipped"> {
  const check = async (tx: Prisma.TransactionClient) => {
    const fresh = await tx.marketSubOrder.findFirst({ where: { id: a.subOrderId, sellerId: a.sellerId, ...GOODS_PART }, select: SELECT });
    if (!fresh || !overdueNow(fresh, a.now) || blockOf(fresh) !== null) throw new MarketRuleError(LEFT_ALONE, "This order isn't one to cancel any more.");
  };
  try {
    await cancelSubOrder({ subOrderId: a.subOrderId, sellerId: a.sellerId, reason: AUTO_CANCEL_REASON, by: { actor: { id: OVERDUE_CANCEL_ACTOR, email: "system:market" }, ip: null }, now: a.now, check }, a.loadGateway);
    return "canceled";
  } catch (err) {
    if (err instanceof MarketRuleError && (err.code === LEFT_ALONE || err.code === "not_found")) return "skipped";
    throw err;
  }
}

/**
 * Warns sellers, then cancels what is still unshipped once the warning is old enough. Does nothing while the marketplace
 * is off, or unless both "cancel orders a seller never ships" and the hours between warning and cancellation are set in
 * the policy. Orders that wait or are left for an admin are only counted, so they never keep the others from their turn.
 */
export async function runOverdueSweep(opts: { now?: Date; limit?: number; loadGateway?: LoadGateway } = {}): Promise<SweepReport> {
  const now = opts.now ?? new Date();
  const limit = opts.limit ?? SWEEP_LIMIT;
  const report: SweepReport = { off: false, warned: 0, waiting: 0, canceled: 0, skipped: 0, failed: 0, more: false };
  if (!(await isMarketEnabled())) return { ...report, off: true };
  const { on, graceHours } = await loadAutoCancel();
  if (!on || graceHours === null) return { ...report, off: true };
  const overdue = await overdueWhere(now);
  const [blocked, waiting, rows] = await Promise.all([
    db.marketSubOrder.count({ where: { AND: [overdue, BLOCKED] } }),
    db.marketSubOrder.count({ where: { AND: [overdue, { NOT: BLOCKED }, { overdueWarning: { is: { cancelAfter: { gt: now } } } }] } }),
    db.marketSubOrder.findMany({
      where: { AND: [overdue, { NOT: BLOCKED }, { OR: [{ overdueWarning: { is: null } }, { overdueWarning: { is: { cancelAfter: { lte: now } } } }] }] },
      orderBy: OLDEST_FIRST, take: limit + 1, select: SELECT,
    }),
  ]);
  report.skipped = blocked;
  report.waiting = waiting;
  report.more = rows.length > limit;
  for (const r of rows.slice(0, limit)) {
    const step = sweepStep({ overdue: overdueNow(r, now), blocked: blockOf(r), warnedAt: r.overdueWarning?.warnedAt ?? null, cancelAfter: r.overdueWarning?.cancelAfter ?? null, now });
    try {
      if (step === "skip") report.skipped++;
      else if (step === "wait") report.waiting++;
      else if (step === "warn") {
        if (await warnSeller(r, now, graceHours)) report.warned++;
        else report.waiting++;
      } else if (step === "cancel") {
        if ((await cancelIfStillOverdue({ subOrderId: r.id, sellerId: r.sellerId, now, loadGateway: opts.loadGateway })) === "skipped") {
          report.skipped++;
          continue;
        }
        report.canceled++;
        await marketAudit("market.suborder.overdue_canceled", { actor: "system", resource: "MarketSubOrder", resourceId: r.id, metadata: { orderId: r.orderId, sellerId: r.sellerId, warnedAt: r.overdueWarning?.warnedAt.toISOString() ?? null } });
      }
    } catch (err) {
      // A refused cancel (it shipped, it went under review) is not a failure. Anything else is.
      if (err instanceof MarketRuleError) report.skipped++;
      else {
        report.failed++;
        console.error("[market] overdue sweep:", r.id, errorKind(err));
      }
    }
  }
  return report;
}
