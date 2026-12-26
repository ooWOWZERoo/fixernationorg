// Overdue orders (SP-M5g): paid orders whose handling time has passed with no tracking number. They are listed for an
// admin, and nothing is canceled from the list. Canceling by itself is off unless the owner switched it on in the policy
// screen (OD21). Even then the seller is warned first, the order must still have no tracking number when the warning
// has aged, and the cancellation is the seller's own cancel path from SP-M3d: the buyer gets everything back.
import { db } from "@/lib/db";
import { sendTransactionalEmail } from "@/lib/email";
import { createNotification } from "@/lib/notifications";
import { siteOrigin } from "@/lib/site-origin";
import { marketAudit } from "./audit";
import { errorKind } from "./connect-errors";
import { MarketRuleError } from "./errors";
import { GOODS_PART } from "./order-changes";
import { getPolicy, getPolicyNumber } from "./policy";
import { cancelSubOrder } from "./refund";
import { OVERDUE_CANCEL_ACTOR, cancelAfterOf, cancelBlock, isOverdue, overdueSince, sweepStep } from "./scorecard-core";
import { AUTO_CANCEL_REASON, warningBody, warningSubject } from "./scorecard-text";

const PAGE_SIZE = 25;
/** How many unshipped orders one look reads. Oldest first, so what is most likely late comes first. */
const CANDIDATE_LIMIT = 1000;
const SWEEP_LIMIT = 200;

type LoadGateway = Parameters<typeof cancelSubOrder>[1];

const CANDIDATES = { status: { in: ["PAID", "ACCEPTED"] as ("PAID" | "ACCEPTED")[] }, trackingNumber: null, shippedAt: null, handlingDays: { not: null }, order: { paidAt: { not: null } }, ...GOODS_PART };

const SELECT = {
  id: true, orderId: true, sellerId: true, status: true, handlingDays: true, shippedAt: true, trackingNumber: true,
  order: { select: { paidAt: true, simulated: true, subOrders: { select: { id: true, status: true, shippedAt: true } } } },
  seller: { select: { displayName: true, isTest: true, ownerUserId: true } },
  lines: { select: { titleSnapshot: true, quantity: true, refundedCents: true } },
  holds: { where: { releasedAt: null }, select: { reason: true } },
  cases: { where: { status: { notIn: ["RESOLVED", "WITHDRAWN"] as ("RESOLVED" | "WITHDRAWN")[] } }, select: { id: true } },
  refunds: { where: { status: { in: ["PENDING", "PROCESSING"] as ("PENDING" | "PROCESSING")[] } }, select: { id: true } },
  overdueWarning: { select: { warnedAt: true, cancelAfter: true } },
} as const;

async function candidates(now: Date, limit: number) {
  const rows = await db.marketSubOrder.findMany({ where: CANDIDATES, orderBy: [{ order: { paidAt: "asc" } }, { id: "asc" }], take: limit + 1, select: SELECT });
  const late = rows.slice(0, limit).filter((r) => isOverdue({ status: r.status, goods: true, paidAt: r.order.paidAt, handlingDays: r.handlingDays, shippedAt: r.shippedAt, trackingNumber: r.trackingNumber }, now));
  return { late, truncated: rows.length > limit };
}

const blockOf = (r: Awaited<ReturnType<typeof candidates>>["late"][number]) =>
  cancelBlock({ underReview: r.holds.some((h) => h.reason === "SELLER_REVIEW"), openHold: r.holds.length > 0, openCase: r.cases.length > 0, refundInFlight: r.refunds.length > 0, refundedCents: r.lines.reduce((n, l) => n + l.refundedCents, 0) });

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
  /** More unshipped orders exist than one look reads. */
  truncated: boolean;
  autoCancel: { on: boolean; graceHours: number | null };
}

export async function loadAutoCancel(): Promise<{ on: boolean; graceHours: number | null }> {
  const [flag, graceHours] = await Promise.all([getPolicy("sla.autoCancel"), getPolicyNumber("sla.cancelGraceHours")]);
  const on = flag.configured && flag.value === true && graceHours !== null;
  return { on, graceHours };
}

export async function loadOverdueQueue(page: number, now: Date = new Date()): Promise<OverdueQueue> {
  const [{ late, truncated }, autoCancel] = await Promise.all([candidates(now, CANDIDATE_LIMIT), loadAutoCancel()]);
  const slice = late.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const rows: OverdueRow[] = slice.map((r) => {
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
  return { rows, total: late.length, page, pages: Math.max(1, Math.ceil(late.length / PAGE_SIZE)), truncated, autoCancel };
}

// ---- The sweep ----

export interface SweepReport {
  off: boolean;
  warned: number;
  waiting: number;
  canceled: number;
  skipped: number;
  failed: number;
  more: boolean;
}

async function warnSeller(r: Awaited<ReturnType<typeof candidates>>["late"][number], now: Date, graceHours: number): Promise<boolean> {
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

/**
 * Cancels one overdue order through the seller's own cancel path, and only if it is still overdue with no tracking
 * number when this runs. A tracking number a moment ago ends it here; cancelSubOrder looks again under the order's lock.
 */
export async function cancelIfStillOverdue(a: { subOrderId: string; sellerId: string; now: Date; loadGateway?: LoadGateway }): Promise<"canceled" | "skipped"> {
  const fresh = await db.marketSubOrder.findFirst({
    where: { id: a.subOrderId, sellerId: a.sellerId, ...GOODS_PART },
    select: { status: true, trackingNumber: true, shippedAt: true, handlingDays: true, order: { select: { paidAt: true } } },
  });
  if (!fresh || !isOverdue({ status: fresh.status, goods: true, paidAt: fresh.order.paidAt, handlingDays: fresh.handlingDays, shippedAt: fresh.shippedAt, trackingNumber: fresh.trackingNumber }, a.now)) return "skipped";
  await cancelSubOrder({ subOrderId: a.subOrderId, sellerId: a.sellerId, reason: AUTO_CANCEL_REASON, by: { actor: { id: OVERDUE_CANCEL_ACTOR, email: "system:market" }, ip: null }, now: a.now }, a.loadGateway);
  return "canceled";
}

/**
 * Warns sellers, then cancels what is still unshipped once the warning is old enough. Does nothing unless both
 * "cancel orders a seller never ships" and the hours between warning and cancellation are set in the policy.
 */
export async function runOverdueSweep(opts: { now?: Date; loadGateway?: LoadGateway } = {}): Promise<SweepReport> {
  const now = opts.now ?? new Date();
  const report: SweepReport = { off: false, warned: 0, waiting: 0, canceled: 0, skipped: 0, failed: 0, more: false };
  const { on, graceHours } = await loadAutoCancel();
  if (!on || graceHours === null) return { ...report, off: true };
  const { late, truncated } = await candidates(now, SWEEP_LIMIT);
  report.more = truncated;
  for (const r of late) {
    const step = sweepStep({ overdue: true, blocked: blockOf(r), warnedAt: r.overdueWarning?.warnedAt ?? null, cancelAfter: r.overdueWarning?.cancelAfter ?? null, now });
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
