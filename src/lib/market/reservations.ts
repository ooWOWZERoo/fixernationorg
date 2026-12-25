// Gives back stock and booked times held by checkouts that ran out of time. Stripe is asked first,
// because a buyer can pay at the last second and that sale must not be lost.
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import type { AuditBy } from "./audit-row";
import { REPLACED_BY_BUYER, closeOpenPayment } from "./close-payment";
import { errorKind } from "./connect-errors";
import type { CheckoutSessionInfo, StripeGateway } from "./gateway/types";
import { idempotencyKeyFor } from "./gateway/guards";
import { sendPendingMarketNotifications } from "./order-notify";
import { onPaidSession, type PaidSessionHook } from "./paid-session";

/** A payment with no session is one we never finished starting. It gets this much longer, in case it still is. */
const NO_SESSION_GRACE_MS = 10 * 60_000;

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
  /** Only checkouts holding a time with this seller. */
  bookingSellerId?: string;
  /** For runs a visitor waits on: how long Stripe gets per checkout. The first one it doesn't answer for ends the run. */
  stripeTimeoutMs?: number;
  /** Start no more after this time (ms). */
  stopAt?: number;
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
    return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("It took too long")), ms); })]);
  } finally {
    clearTimeout(timer);
  }
}

const PAYMENT_SELECT = { id: true, orderId: true, simulated: true, stripeCheckoutSessionId: true, expiresAt: true } satisfies Prisma.MarketPaymentSelect;
type SweptPayment = Prisma.MarketPaymentGetPayload<{ select: typeof PAYMENT_SELECT }>;

/** Asks Stripe about each payment, then closes the ones that can't be paid any more. One that can't be settled keeps its stock. */
async function settlePayments(due: SweptPayment[], opts: SweepOptions, ending: (p: SweptPayment) => { outcome: "EXPIRED" | "CANCELED"; reason: string }): Promise<Omit<ReleaseReport, "checked" | "more">> {
  const { loadGateway, by = "system", now = new Date(), onPaid = onPaidSession, stripeTimeoutMs, stopAt } = opts;
  const report: Omit<ReleaseReport, "checked" | "more"> = { released: 0, paid: 0, left: [] };
  let gateway: StripeGateway | null = null;

  for (const payment of due) {
    if (stopAt !== undefined && Date.now() > stopAt) break;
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
          if ((await onPaid(gateway, sessionId)) === "released") report.released += 1;
          else report.paid += 1;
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

const holding = ({ variantIds, bookingSellerId }: Pick<SweepOptions, "variantIds" | "bookingSellerId">): Prisma.MarketPaymentWhereInput => {
  const line = variantIds ? { variantId: { in: variantIds } } : bookingSellerId ? { booking: { sellerId: bookingSellerId } } : null;
  return line ? { order: { subOrders: { some: { lines: { some: line } } } } } : {};
};

/** How many unsent order emails one sweep tries, and how long it waits for them. */
const SWEEP_EMAILS = 10;
const SWEEP_EMAIL_WAIT_MS = 8_000;

/** Safe to run at any time, and by two people at once. Also sends order emails that didn't go out earlier. */
export async function releaseExpiredReservations(opts: ReleaseOptions): Promise<ReleaseReport> {
  const { now = new Date(), limit = 50, retryAfterMs } = opts;
  const due = await db.marketPayment.findMany({
    where: {
      status: "OPEN",
      OR: [
        { stripeCheckoutSessionId: { not: null }, expiresAt: { lte: now } },
        { stripeCheckoutSessionId: null, expiresAt: { lte: new Date(now.getTime() - NO_SESSION_GRACE_MS) } },
      ],
      ...holding(opts),
      ...(retryAfterMs === undefined ? {} : { updatedAt: { lte: new Date(now.getTime() - retryAfterMs) } }),
    },
    // Ones that couldn't be released are touched above and go to the back, so they never block the rest.
    orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
    take: limit,
    select: PAYMENT_SELECT,
  });
  const report = await settlePayments(due, { ...opts, now }, (p) => ({ outcome: "EXPIRED", reason: p.stripeCheckoutSessionId ? "session_expired" : "never_started" }));
  // Not while a visitor waits for a page.
  if (opts.stripeTimeoutMs === undefined) {
    await within(sendPendingMarketNotifications({ limit: Math.min(limit, SWEEP_EMAILS) }), SWEEP_EMAIL_WAIT_MS)
      .catch((err) => console.error("[market] unsent order emails are still waiting:", errorKind(err)));
  }
  return { checked: due.length, ...report, more: due.length === limit };
}

/**
 * Closes a buyer's own unpaid checkouts, overdue or not. One without a session
 * can close straight away: its payment page is only handed out while the
 * payment is still open, so nobody can be paying on it. The balance of a booking holds nothing, so it stays.
 */
export async function closeBuyerCheckouts(buyerId: string, opts: SweepOptions & { startedOnly?: boolean }): Promise<Omit<ReleaseReport, "checked" | "more">> {
  const { now = new Date(), limit = 10 } = opts;
  const open = await db.marketPayment.findMany({
    where: { status: "OPEN", kind: { not: "BALANCE" }, order: { buyerId }, AND: [holding(opts)], ...(opts.startedOnly ? { stripeCheckoutSessionId: { not: null } } : {}) },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: limit,
    select: PAYMENT_SELECT,
  });
  return settlePayments(open, { ...opts, now }, (p) => (p.expiresAt <= now ? { outcome: "EXPIRED", reason: "session_expired" } : { outcome: "CANCELED", reason: REPLACED_BY_BUYER }));
}

/** Ends a booking's open balance payment, or records it if the buyer got there first. Stripe is asked, and anything in `left` isn't settled yet. */
export async function closeBalancePayment(orderId: string, reason: string, opts: SweepOptions): Promise<Omit<ReleaseReport, "checked" | "more">> {
  const open = await db.marketPayment.findMany({ where: { orderId, kind: "BALANCE", status: "OPEN" }, select: PAYMENT_SELECT });
  return settlePayments(open, opts, () => ({ outcome: "EXPIRED", reason }));
}

/**
 * The daily job's turn, and part of the admin "Run now" on payouts: frees stock and booked times nobody paid for.
 * It stops after a while and never throws, so sellers still get paid. Whatever is left is tried by the next run.
 */
export async function releaseOverdueHolds(loadGateway: SweepOptions["loadGateway"], by: SweepOptions["by"] = "system"): Promise<ReleaseReport | null> {
  try {
    return await releaseExpiredReservations({ loadGateway, by, limit: 25, stripeTimeoutMs: 5_000, stopAt: Date.now() + 8_000 });
  } catch (err) {
    console.error("[market] overdue holds weren't released:", errorKind(err));
    return null;
  }
}

/** How many checkouts one page view may ask Stripe about, how long it waits for each, and how soon a kept one is asked about again. */
const VIEW_LIMIT = 3;
const VIEW_STRIPE_TIMEOUT_MS = 4_000;
const VIEW_RETRY_MS = 60_000;

type FreeHeld = { buyerId: string | null; loadGateway: () => Promise<StripeGateway>; now?: Date };

async function freeHeld(a: FreeHeld & Pick<SweepOptions, "variantIds" | "bookingSellerId">): Promise<boolean> {
  const { buyerId, ...held } = a;
  const bounds = { ...held, stripeTimeoutMs: VIEW_STRIPE_TIMEOUT_MS };
  let freed = 0;
  try {
    const overdue = await releaseExpiredReservations({ ...bounds, limit: VIEW_LIMIT, retryAfterMs: VIEW_RETRY_MS });
    freed = overdue.released;
    const spare = VIEW_LIMIT - overdue.checked;
    if (buyerId && spare > 0 && !overdue.left.some((l) => l.reason === "stripe_unreachable")) {
      freed += (await closeBuyerCheckouts(buyerId, { ...bounds, limit: spare, startedOnly: true })).released;
    }
  } catch (err) {
    console.error("[market] held stock or times weren't checked:", errorKind(err));
  }
  return freed > 0;
}

/**
 * For items that look sold out: gives back stock held by overdue checkouts, and
 * by this buyer's own unfinished ones. Stripe has to confirm each is closed
 * first. True when something was freed. Never throws: if it can't, the item
 * just stays sold out.
 */
export const freeHeldStock = (a: FreeHeld & { variantIds: string[] }): Promise<boolean> => freeHeld(a);

/** The same for a seller's times. Pass the buyer only when they came back from the payment page without paying. */
export const freeHeldTimes = (a: FreeHeld & { bookingSellerId: string }): Promise<boolean> => freeHeld(a);
