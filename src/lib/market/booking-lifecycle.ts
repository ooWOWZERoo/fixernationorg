// What happens to a booking after its deposit: done, missed, canceled, confirmed, or never paid in full. Each move takes
// the order's lock and then the seller's calendar lock, reads the booking again, and saves its audit entry and messages with
// it, so two clicks at once do it once. None of this looks at the marketplace switches: what was booked is finished.
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { marketAuditTx, type AuditBy } from "./audit-row";
import { lockSellerCalendar } from "./availability";
import { agreedCancelHours, cancelTerms, hasStarted } from "./booking-lifecycle-core";
import { notifyBooking } from "./booking-notify";
import { startPayoutWait } from "./booking-release";
import { errorKind } from "./connect-errors";
import { BuyerError, MarketRuleError } from "./errors";
import { addDays } from "./fulfilment-core";
import { getGateway, type StripeGateway } from "./gateway";
import { requireNote } from "./holds";
import { flagForReview, lockOrder } from "./order-changes";
import { alertAdmins, sendPendingMarketNotifications } from "./order-notify";
import { UNPAID_BALANCE_NOTE, UNRECORDED_PAYMENT } from "./order-text";
import { runRefund, saveBookingCancelRefund, type RefundState } from "./refund";
import { closeBalancePayment } from "./reservations";
import { getMarketRules } from "./rules";
import { maskText } from "./scrub";

type Tx = Prisma.TransactionClient;
type By = AuditBy | "system";
type LoadGateway = () => Promise<StripeGateway>;
const TX_OPTIONS = { timeout: 30_000, maxWait: 10_000 } as const;
const audited = (by: By) => (by === "system" ? { actor: "system" as const } : by);

const SELECT = {
  id: true, status: true, sellerId: true, buyerId: true, startAt: true, depositCents: true, balanceCents: true, cancelFreeHours: true, balanceDueAt: true, completedAt: true, confirmedByBuyerAt: true,
  orderLine: {
    select: {
      id: true, termsSnapshot: true,
      subOrder: { select: { id: true, orderId: true, status: true, order: { select: { simulated: true, reviewReason: true, payments: { select: { kind: true, status: true } }, refunds: { where: { status: "PENDING" }, select: { id: true } } } } } },
    },
  },
} satisfies Prisma.BookingSelect;

/** Locks a booking whose deposit is paid and reads it. `where` says whose it has to be: anybody else's doesn't exist. */
export async function lockBooking(tx: Tx, bookingId: string, where: Prisma.BookingWhereInput) {
  const head = await tx.booking.findFirst({ where: { AND: [{ id: bookingId, orderLine: { subOrder: { order: { paidAt: { not: null } } } } }, where] }, select: { sellerId: true, orderLine: { select: { subOrder: { select: { orderId: true } } } } } });
  if (!head) throw new BuyerError("not_found", "That booking doesn't exist.", 404);
  await lockOrder(tx, head.orderLine.subOrder.orderId);
  await lockSellerCalendar(tx, head.sellerId);
  const b = await tx.booking.findUniqueOrThrow({ where: { id: bookingId }, select: SELECT });
  const { subOrder } = b.orderLine;
  return { ...b, subOrderId: subOrder.id, orderId: subOrder.orderId, partStatus: subOrder.status, order: subOrder.order };
}
type Locked = Awaited<ReturnType<typeof lockBooking>>;

const NOW_IS: Record<string, string> = {
  AWAITING_BALANCE: "This booking is marked as done and waits for the balance.", COMPLETED: "This booking is already done.", UNPAID_BALANCE: "The time to pay the balance of this booking is over.",
  CANCELED_BY_BUYER: "This booking was canceled.", CANCELED_BY_SELLER: "This booking was canceled.", NO_SHOW: "This booking was marked as missed.",
};
export const notNow = (status: string) => new BuyerError("wrong_status", (NOW_IS[status] ?? "This booking can't be changed right now.") + " Reload the page.");

/** Money is moving back, or we have a payment we can't place. Whatever comes next depends on how that ends. */
export function assertSettled(b: Locked): void {
  if (b.order.refunds.length > 0) throw new BuyerError("refund_running", "A refund on this booking isn't finished yet. Try again in a few minutes.");
  if (b.order.reviewReason?.includes(UNRECORDED_PAYMENT)) throw new BuyerError("checking_payment", "We're checking a payment for this booking. Our team has been told, so please wait for them, and don't pay again.");
}

/** Only from the status it was read in. The locks make a miss impossible, so one is a bug, not a race. */
async function move(tx: Tx, b: Locked, data: Prisma.BookingUpdateManyMutationInput & { status: Prisma.BookingUpdateManyMutationInput["status"] }, action: string, by: By, metadata: Record<string, unknown> = {}): Promise<void> {
  const { count } = await tx.booking.updateMany({ where: { id: b.id, status: b.status }, data });
  if (count !== 1) throw notNow("");
  await marketAuditTx(tx, action, { ...audited(by), resource: "Booking", resourceId: b.id, metadata: { orderId: b.orderId, sellerId: b.sellerId, from: b.status, to: data.status, ...metadata } });
}

/** They're saved with the move. A failure here only delays them. */
export const sendBookingEmails = (orderId: string) =>
  sendPendingMarketNotifications({ orderId }).catch((err) => console.error("[market] booking email not sent yet:", orderId, errorKind(err)));

export interface SellerMove {
  bookingId: string;
  sellerId: string;
  by: AuditBy;
  now?: Date;
}

/** The seller says the work is done. With a balance left the buyer is asked for it. Paid in full, the payout wait starts. */
export async function completeBooking(a: SellerMove): Promise<{ status: "AWAITING_BALANCE" | "COMPLETED" }> {
  const now = a.now ?? new Date();
  const done = await db.$transaction(async (tx) => {
    const b = await lockBooking(tx, a.bookingId, { sellerId: a.sellerId });
    // A second click finds it done.
    if (b.status === "AWAITING_BALANCE" || b.status === "COMPLETED") return { orderId: b.orderId, status: b.status };
    if (b.status !== "CONFIRMED") throw notNow(b.status);
    assertSettled(b);
    if (!hasStarted(b.startAt, now)) throw new BuyerError("not_started", "You can mark this as done once it has started.");
    if (b.balanceCents === 0) {
      await move(tx, b, { status: "COMPLETED", completedAt: now }, "market.booking.completed", a.by);
      await startPayoutWait(tx, { bookingId: b.id, subOrderId: b.subOrderId, from: now, why: "paid_in_full", by: a.by });
      await notifyBooking(tx, b.id, "DONE");
      return { orderId: b.orderId, status: "COMPLETED" as const };
    }
    // Asked for now, so a missing payout rule stops the seller here and not the buyer's payment later.
    const { balanceDueDays } = await getMarketRules(["balanceDueDays", "serviceReleaseDays"], tx);
    const balanceDueAt = addDays(now, balanceDueDays);
    await move(tx, b, { status: "AWAITING_BALANCE", completedAt: now, balanceDueAt }, "market.booking.completed", a.by, { balanceCents: b.balanceCents, balanceDueAt });
    await notifyBooking(tx, b.id, "BALANCE_DUE");
    return { orderId: b.orderId, status: "AWAITING_BALANCE" as const };
  }, TX_OPTIONS);
  await sendBookingEmails(done.orderId);
  return { status: done.status };
}

/** The buyer wasn't there. The seller keeps the deposit, less our share of the fee (R15). */
export async function markNoShow(a: SellerMove): Promise<void> {
  const now = a.now ?? new Date();
  const orderId = await db.$transaction(async (tx) => {
    const b = await lockBooking(tx, a.bookingId, { sellerId: a.sellerId });
    if (b.status === "NO_SHOW") return b.orderId;
    if (b.status !== "CONFIRMED") throw notNow(b.status);
    assertSettled(b);
    if (!hasStarted(b.startAt, now)) throw new BuyerError("not_started", "You can only mark a booking as missed after it was due to start.");
    await move(tx, b, { status: "NO_SHOW" }, "market.booking.no_show", a.by, { depositCents: b.depositCents });
    await startPayoutWait(tx, { bookingId: b.id, subOrderId: b.subOrderId, from: now, why: "no_show", by: a.by });
    await notifyBooking(tx, b.id, "NO_SHOW");
    return b.orderId;
  }, TX_OPTIONS);
  await sendBookingEmails(orderId);
}

/** The buyer is happy with the work. It's only recorded: the seller is paid on the same day as before (Q3). */
export async function confirmDone(a: { bookingId: string; buyerId: string; by: AuditBy; now?: Date }): Promise<void> {
  const orderId = await db.$transaction(async (tx) => {
    const b = await lockBooking(tx, a.bookingId, { buyerId: a.buyerId });
    if (b.confirmedByBuyerAt !== null) return b.orderId;
    if (b.status !== "COMPLETED") throw new BuyerError("wrong_status", "You can confirm the work once it's done and paid for. Reload the page.");
    await move(tx, b, { status: "COMPLETED", confirmedByBuyerAt: a.now ?? new Date() }, "market.booking.buyer_confirmed", a.by);
    await notifyBooking(tx, b.id, "BUYER_CONFIRMED");
    return b.orderId;
  }, TX_OPTIONS);
  await sendBookingEmails(orderId);
}

export type CancelOutcome = "refund" | "deposit_kept";

export interface CancelBooking {
  bookingId: string;
  /** Who is canceling. The booking has to be theirs. */
  who: { side: "BUYER"; buyerId: string } | { side: "SELLER"; sellerId: string };
  /** The seller says why. A buyer doesn't have to. */
  reason: string | null;
  /** What the buyer was told would happen. If the cutoff has passed since, nothing does. */
  expected: CancelOutcome;
  by: AuditBy;
  now?: Date;
}

/**
 * Cancels a booking and gives its time back. The buyer gets the deposit if they're in time, and everything if it's the
 * seller who cancels. Otherwise the seller keeps the deposit (R15). A refund is saved in the same transaction, so one that's
 * cut off is finished by the daily run, and one that Stripe refuses waits for an admin.
 */
export async function cancelBooking(a: CancelBooking, loadGateway: LoadGateway = getGateway): Promise<{ outcome: CancelOutcome; refund: RefundState | null }> {
  const { who } = a;
  const now = a.now ?? new Date();
  const bySeller = who.side === "SELLER";
  const reason = bySeller ? requireNote(a.reason ?? "") : a.reason?.trim().slice(0, 500) || null;
  const saved = await db.$transaction(async (tx) => {
    const b = await lockBooking(tx, a.bookingId, bySeller ? { sellerId: who.sellerId } : { buyerId: who.buyerId });
    const status = bySeller ? ("CANCELED_BY_SELLER" as const) : ("CANCELED_BY_BUYER" as const);
    if (b.status === status) {
      const refund = await tx.marketRefund.findUnique({ where: { nonce: "cancel:" + b.subOrderId }, select: { id: true } });
      return { orderId: b.orderId, refundId: refund?.id ?? null, resumed: true };
    }
    if (b.status !== "CONFIRMED") throw notNow(b.status);
    assertSettled(b);
    const terms = cancelTerms({ startAt: b.startAt, cancelFreeHours: agreedCancelHours(b.orderLine.termsSnapshot, b.cancelFreeHours) }, now);
    if (!bySeller && terms === "started") throw new BuyerError("already_started", "This booking has already started, so it can't be canceled here. Message the seller instead.");
    const outcome: CancelOutcome = bySeller || terms === "free" ? "refund" : "deposit_kept";
    if (outcome !== a.expected) throw new BuyerError("cancel_terms_changed", "The free cancellation time just ran out, so you wouldn't get your deposit back. Nothing was canceled. Reload the page to see what happens now.");
    const seller = { cancelReason: reason, status };
    if (outcome === "deposit_kept") {
      await move(tx, b, seller, "market.booking.canceled", a.by, { why: "late", depositCents: b.depositCents, reason: reason && maskText(reason) });
      await startPayoutWait(tx, { bookingId: b.id, subOrderId: b.subOrderId, from: now, why: "canceled_late", by: a.by });
      await notifyBooking(tx, b.id, "CANCELED_LATE");
      return { orderId: b.orderId, refundId: null, resumed: false };
    }
    const refund = await saveBookingCancelRefund(tx, { orderId: b.orderId, subOrderId: b.subOrderId, reason: reason ?? "The buyer canceled in time.", by: a.by });
    const part = await tx.marketSubOrder.updateMany({ where: { id: b.subOrderId, status: "PAID" }, data: { status: "CANCELED", canceledAt: now, canceledBy: a.by.actor.id ?? "unknown" } });
    if (part.count !== 1) throw notNow("");
    await move(tx, b, seller, "market.booking.canceled", a.by, { why: bySeller ? "seller" : "in_time", refundId: refund.id, amountCents: refund.amountCents, reason: reason && maskText(reason) });
    await notifyBooking(tx, b.id, bySeller ? "CANCELED_BY_SELLER" : "CANCELED_IN_TIME");
    return { orderId: b.orderId, refundId: refund.id, resumed: false };
  }, TX_OPTIONS);
  let refund: RefundState | null = null;
  if (saved.refundId) {
    try {
      refund = (await runRefund(await loadGateway(), saved.refundId, { resumed: saved.resumed, by: a.by })).state;
    } catch (err) {
      // The booking is canceled and the refund is saved. The daily run sends it.
      console.error("[market] refund for a canceled booking not sent yet:", saved.orderId, errorKind(err));
      refund = "waiting";
    }
  }
  await sendBookingEmails(saved.orderId);
  return { outcome: saved.refundId ? "refund" : "deposit_kept", refund };
}

// ---- The daily run ----

export interface BookingSweepReport {
  checked: number;
  /** Balances that were never paid. The seller keeps the deposit. */
  unpaid: number;
  /** Paid at the last moment, and recorded. */
  paid: number;
  /** Stripe couldn't say yet. The next run tries again. */
  left: number;
  more: boolean;
}

export interface BookingSweepOptions {
  loadGateway?: LoadGateway;
  by?: By;
  now?: Date;
  limit?: number;
  /** Stop starting new ones after this long. */
  budgetMs?: number;
}

/** The time to pay is over. False when it was paid, or somebody else got here first. */
async function expireBalance(bookingId: string, now: Date, by: By): Promise<boolean> {
  return db.$transaction(async (tx) => {
    const b = await lockBooking(tx, bookingId, {});
    const open = b.order.payments.some((p) => p.kind === "BALANCE" && (p.status === "OPEN" || p.status === "PAID"));
    if (b.status !== "AWAITING_BALANCE" || b.balanceDueAt === null || b.balanceDueAt > now || open) return false;
    // An admin or a refund has to finish first. It's looked at again tomorrow.
    if (b.order.refunds.length > 0 || b.order.reviewReason?.includes(UNRECORDED_PAYMENT)) return false;
    await move(tx, b, { status: "UNPAID_BALANCE" }, "market.booking.balance_unpaid", by, { balanceCents: b.balanceCents, balanceDueAt: b.balanceDueAt });
    await startPayoutWait(tx, { bookingId: b.id, subOrderId: b.subOrderId, from: b.balanceDueAt, why: "balance_unpaid", by });
    // In the admin queue without a hold: the deposit is the seller's either way (R16).
    await flagForReview(tx, b.orderId, UNPAID_BALANCE_NOTE);
    await alertAdmins(tx, b.orderId, "A booking's balance wasn't paid", UNPAID_BALANCE_NOTE);
    await notifyBooking(tx, b.id, "BALANCE_UNPAID");
    return true;
  }, TX_OPTIONS);
}

/**
 * Closes bookings whose balance is overdue. Stripe closes the payment page first, because a buyer can pay in the last second.
 * It moves no money, so the payout pause doesn't stop it. Paying sellers once their wait is over ("auto-release") is
 * runPayoutSweep()'s job, straight after this: a finished booking is a part of an order like any other to it.
 */
export async function runBookingSweep(opts: BookingSweepOptions = {}): Promise<BookingSweepReport> {
  const { loadGateway = getGateway, by = "system", now = new Date(), limit = 50, budgetMs = 10_000 } = opts;
  const stopAt = Date.now() + budgetMs;
  const due = await db.booking.findMany({
    where: { status: "AWAITING_BALANCE", balanceDueAt: { lte: now } },
    // Ones that couldn't be closed are touched below and go to the back, so they never keep the rest waiting.
    orderBy: [{ updatedAt: "asc" }, { id: "asc" }], take: limit + 1,
    select: { id: true, orderLine: { select: { subOrder: { select: { orderId: true } } } } },
  });
  const report: BookingSweepReport = { checked: 0, unpaid: 0, paid: 0, left: 0, more: due.length > limit };
  const leave = async (id: string) => {
    report.left += 1;
    await db.booking.updateMany({ where: { id, status: "AWAITING_BALANCE" }, data: { updatedAt: new Date() } }).catch(() => {});
  };
  for (const b of due.slice(0, limit)) {
    if (Date.now() > stopAt) return { ...report, more: true };
    report.checked += 1;
    const { orderId } = b.orderLine.subOrder;
    try {
      const page = await closeBalancePayment(orderId, "balance_due", { loadGateway, by, now, stripeTimeoutMs: 5_000 });
      report.paid += page.paid;
      if (page.paid > 0) continue;
      if (page.left.length === 0 && (await expireBalance(b.id, now, by))) {
        report.unpaid += 1;
        await sendBookingEmails(orderId);
      } else await leave(b.id);
    } catch (err) {
      await leave(b.id);
      console.error("[market] overdue balance not closed:", b.id, errorKind(err));
    }
  }
  return report;
}

/** For the jobs that pay sellers afterwards: a problem here never stops that. */
export async function trySweepBookings(opts: BookingSweepOptions = {}): Promise<BookingSweepReport | null> {
  try {
    return await runBookingSweep(opts);
  } catch (err) {
    console.error("[market] bookings weren't checked:", errorKind(err));
    return null;
  }
}
