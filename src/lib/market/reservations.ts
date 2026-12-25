// Gives back stock held by checkouts that ran out of time. Stripe is asked first,
// because a buyer can pay at the last second and that sale must not be lost.
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { marketAuditTx, type AuditBy } from "./audit-row";
import { errorKind } from "./connect-errors";
import { MarketError } from "./errors";
import type { CheckoutSessionInfo, StripeGateway } from "./gateway/types";
import { idempotencyKeyFor } from "./gateway/guards";
import { releaseVariantStock } from "./listing-stock";
import { onPaidSession, type PaidSessionHook } from "./paid-session";

/** A payment with no session is one we never finished starting. It gets this much longer, in case it still is. */
const NO_SESSION_GRACE_MS = 10 * 60_000;

/**
 * Ends an open payment: the payment, its order and the seller parts close, and
 * the stock goes back, with an audit entry. Returns false when the payment is no
 * longer open, so whoever got there first wins. Run it in a transaction.
 */
export async function closeOpenPayment(
  tx: Prisma.TransactionClient,
  a: { paymentId: string; outcome: "EXPIRED" | "CANCELED"; reason: string; by: AuditBy | "system"; now: Date },
): Promise<boolean> {
  const { count } = await tx.marketPayment.updateMany({ where: { id: a.paymentId, status: "OPEN" }, data: { status: a.outcome } });
  if (count === 0) return false;
  const { orderId } = await tx.marketPayment.findUniqueOrThrow({ where: { id: a.paymentId }, select: { orderId: true } });
  const order = await tx.marketOrder.updateMany({ where: { id: orderId, status: "PENDING" }, data: { status: a.outcome } });
  // An open payment on an order that isn't pending should be impossible. Undo everything and let someone look.
  if (order.count !== 1) throw new MarketError("order_not_pending", "The order for this payment isn't waiting to be paid.");
  await tx.marketSubOrder.updateMany({ where: { orderId, status: "PENDING" }, data: { status: "CANCELED", canceledAt: a.now, canceledBy: "system:market" } });
  const lines = await tx.marketOrderLine.findMany({ where: { subOrder: { orderId } }, select: { variantId: true, quantity: true } });
  const stuck = await releaseVariantStock(tx, lines.flatMap((l) => (l.variantId ? [{ variantId: l.variantId, quantity: l.quantity }] : [])));
  if (stuck) throw new MarketError("release_mismatch", "The stock held for option " + stuck + " doesn't match this order.");
  await marketAuditTx(tx, "market.reservation.released", {
    ...(a.by === "system" ? { actor: "system" as const } : a.by),
    resource: "MarketOrder", resourceId: orderId,
    metadata: { paymentId: a.paymentId, outcome: a.outcome, reason: a.reason, lineCount: lines.length },
  });
  return true;
}

export type LeftReason = "stripe_unreachable" | "wrong_stripe_mode" | "paid_not_finished" | "session_unclear" | "release_failed";

export interface ReleaseReport {
  checked: number;
  released: number;
  /** Paid at the last moment, and finished by the hook. */
  paid: number;
  /** Still holding stock. Nothing here is dropped: the next run tries again. */
  left: { orderId: string; reason: LeftReason }[];
  /** True when there may be more than this run looked at. */
  more: boolean;
}

interface SweepOptions {
  /** Called only when there's a session to ask about, so an idle run never needs Stripe. */
  loadGateway: () => Promise<StripeGateway>;
  by?: AuditBy | "system";
  now?: Date;
  limit?: number;
  onPaid?: PaidSessionHook;
  /** Only checkouts holding one of these options. */
  variantIds?: string[];
  /** For runs a visitor waits on: how long Stripe gets per checkout. The first one it doesn't answer for ends the run. */
  stripeTimeoutMs?: number;
}

export interface ReleaseOptions extends SweepOptions {
  /** Skips checkouts that were tried and kept this recently. */
  retryAfterMs?: number;
}

const isPaid = (s: CheckoutSessionInfo) => s.paymentStatus === "paid" || s.status === "complete";

/** Closes the session if it's still open. Buyers can pay while we ask, so a refusal means look again. */
async function settleSession(gateway: StripeGateway, sessionId: string, paymentId: string): Promise<"paid" | "ended" | "unclear"> {
  let s = await gateway.retrieveCheckoutSession(sessionId);
  if (!isPaid(s) && s.status === "open") {
    try {
      s = await gateway.expireCheckoutSession({ sessionId, idempotencyKey: idempotencyKeyFor("expire", paymentId) });
    } catch {
      s = await gateway.retrieveCheckoutSession(sessionId);
    }
  }
  return isPaid(s) ? "paid" : s.status === "expired" ? "ended" : "unclear";
}

/** Giving up only stops the waiting. A session that closes afterwards is picked up by the next run. */
export async function within<T>(work: Promise<T>, ms: number | undefined): Promise<T> {
  if (ms === undefined) return work;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Stripe took too long")), ms); })]);
  } finally {
    clearTimeout(timer);
  }
}

const PAYMENT_SELECT = { id: true, orderId: true, simulated: true, stripeCheckoutSessionId: true, expiresAt: true } satisfies Prisma.MarketPaymentSelect;
type SweptPayment = Prisma.MarketPaymentGetPayload<{ select: typeof PAYMENT_SELECT }>;

/** Asks Stripe about each payment, then closes the ones that can't be paid any more. One that can't be settled keeps its stock. */
async function settlePayments(due: SweptPayment[], opts: SweepOptions, ending: (p: SweptPayment) => { outcome: "EXPIRED" | "CANCELED"; reason: string }): Promise<Omit<ReleaseReport, "checked" | "more">> {
  const { loadGateway, by = "system", now = new Date(), onPaid = onPaidSession, stripeTimeoutMs } = opts;
  const report: Omit<ReleaseReport, "checked" | "more"> = { released: 0, paid: 0, left: [] };
  let gateway: StripeGateway | null = null;

  for (const payment of due) {
    const leave = async (reason: LeftReason, err?: unknown) => {
      report.left.push({ orderId: payment.orderId, reason });
      console.error("[market] reservation kept:", payment.orderId, reason, err === undefined ? "" : errorKind(err));
      await db.marketPayment.updateMany({ where: { id: payment.id, status: "OPEN" }, data: { updatedAt: new Date() } }).catch(() => {});
    };

    const sessionId = payment.stripeCheckoutSessionId;
    if (sessionId) {
      let state: Awaited<ReturnType<typeof settleSession>>;
      try {
        gateway ??= await loadGateway();
        if (payment.simulated !== (gateway.kind === "simulated")) {
          await leave("wrong_stripe_mode");
          continue;
        }
        state = await within(settleSession(gateway, sessionId, payment.id), stripeTimeoutMs);
      } catch (err) {
        await leave("stripe_unreachable", err);
        if (stripeTimeoutMs !== undefined) break;
        continue;
      }
      if (state === "unclear") {
        await leave("session_unclear");
        continue;
      }
      if (state === "paid") {
        try {
          await onPaid(gateway, sessionId);
          report.paid += 1;
        } catch (err) {
          await leave("paid_not_finished", err);
        }
        continue;
      }
    }

    try {
      const closed = await db.$transaction((tx) => closeOpenPayment(tx, { paymentId: payment.id, ...ending(payment), by, now }));
      if (closed) report.released += 1;
    } catch (err) {
      await leave("release_failed", err);
    }
  }
  return report;
}

const holding = (variantIds: string[] | undefined): Prisma.MarketPaymentWhereInput =>
  variantIds ? { order: { subOrders: { some: { lines: { some: { variantId: { in: variantIds } } } } } } } : {};

/** Safe to run at any time, and by two people at once. */
export async function releaseExpiredReservations(opts: ReleaseOptions): Promise<ReleaseReport> {
  const { now = new Date(), limit = 50, retryAfterMs } = opts;
  const due = await db.marketPayment.findMany({
    where: {
      status: "OPEN",
      OR: [
        { stripeCheckoutSessionId: { not: null }, expiresAt: { lte: now } },
        { stripeCheckoutSessionId: null, expiresAt: { lte: new Date(now.getTime() - NO_SESSION_GRACE_MS) } },
      ],
      ...holding(opts.variantIds),
      ...(retryAfterMs === undefined ? {} : { updatedAt: { lte: new Date(now.getTime() - retryAfterMs) } }),
    },
    // Ones that couldn't be released are touched above and go to the back, so they never block the rest.
    orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
    take: limit,
    select: PAYMENT_SELECT,
  });
  const report = await settlePayments(due, { ...opts, now }, (p) => ({ outcome: "EXPIRED", reason: p.stripeCheckoutSessionId ? "session_expired" : "never_started" }));
  return { checked: due.length, ...report, more: due.length === limit };
}

/**
 * Closes a buyer's own unpaid checkouts, overdue or not. One without a session
 * can close straight away: its payment page is only handed out while the
 * payment is still open, so nobody can be paying on it.
 */
export async function closeBuyerCheckouts(buyerId: string, opts: SweepOptions & { startedOnly?: boolean }): Promise<Omit<ReleaseReport, "checked" | "more">> {
  const { now = new Date(), limit = 10 } = opts;
  const open = await db.marketPayment.findMany({
    where: { status: "OPEN", order: { buyerId }, AND: [holding(opts.variantIds)], ...(opts.startedOnly ? { stripeCheckoutSessionId: { not: null } } : {}) },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: limit,
    select: PAYMENT_SELECT,
  });
  return settlePayments(open, { ...opts, now }, (p) => (p.expiresAt <= now ? { outcome: "EXPIRED", reason: "session_expired" } : { outcome: "CANCELED", reason: "replaced_by_buyer" }));
}

/** How many checkouts one page view may ask Stripe about, how long it waits for each, and how soon a kept one is asked about again. */
const VIEW_LIMIT = 3;
const VIEW_STRIPE_TIMEOUT_MS = 4_000;
const VIEW_RETRY_MS = 60_000;

/**
 * For items that look sold out: gives back stock held by overdue checkouts, and
 * by this buyer's own unfinished ones. Stripe has to confirm each is closed
 * first. True when something was freed. Never throws: if it can't, the item
 * just stays sold out.
 */
export async function freeHeldStock(a: { variantIds: string[]; buyerId: string | null; loadGateway: () => Promise<StripeGateway>; now?: Date }): Promise<boolean> {
  const bounds = { loadGateway: a.loadGateway, variantIds: a.variantIds, now: a.now, stripeTimeoutMs: VIEW_STRIPE_TIMEOUT_MS };
  let freed = 0;
  try {
    const overdue = await releaseExpiredReservations({ ...bounds, limit: VIEW_LIMIT, retryAfterMs: VIEW_RETRY_MS });
    freed = overdue.released;
    const spare = VIEW_LIMIT - overdue.checked;
    if (a.buyerId && spare > 0 && !overdue.left.some((l) => l.reason === "stripe_unreachable")) {
      freed += (await closeBuyerCheckouts(a.buyerId, { ...bounds, limit: spare, startedOnly: true })).released;
    }
  } catch (err) {
    console.error("[market] held stock wasn't checked:", errorKind(err));
  }
  return freed > 0;
}
