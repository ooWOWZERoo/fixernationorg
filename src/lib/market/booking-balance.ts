// The buyer pays the rest of a booking once the work is done. The link we send goes to the booking's page, because a Stripe
// page can't last until the balance is due. Each press opens the page that's already there, or a new one. The payment is
// recorded by finalizeMarketPayment(), like every other.
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { marketAuditTx, type AuditBy } from "./audit-row";
import { balancePageEnds } from "./booking-lifecycle-core";
import { assertSettled, lockBooking, notNow } from "./booking-lifecycle";
import { bookingPath } from "./booking-text";
import { openPaymentPage } from "./checkout";
import { taxCodeFor } from "./checkout-core";
import { errorKind } from "./connect-errors";
import { BuyerError } from "./errors";
import { finalizeMarketPayment } from "./finalize";
import { idempotencyKeyFor } from "./gateway/guards";
import type { StripeGateway } from "./gateway/types";
import { closeBalancePayment } from "./reservations";
import { stripeReturnOrigin } from "./return-origin";

/** Another tab is asking Stripe for the page right now. After this long it surely isn't any more. */
const OPENING_MS = 30_000;
const FAILED = "We couldn't open the payment page. You haven't been charged. Try again in a minute.";

export interface PayBalance {
  bookingId: string;
  buyer: { id: string; email: string | null };
  by: AuditBy;
}
export type BalancePage = { url: string } | { paid: true };

const OPEN = { kind: "BALANCE", status: "OPEN" } satisfies Prisma.MarketPaymentWhereInput;
const openPayment = (orderId: string) => db.marketPayment.findFirst({ where: { orderId, ...OPEN }, orderBy: { attempt: "desc" } });

/** Deals with a page opened earlier. Null when a new one can be made. */
async function earlierPage(gateway: StripeGateway, orderId: string, by: AuditBy, now: Date): Promise<BalancePage | null> {
  const open = await openPayment(orderId);
  if (!open) return null;
  if (open.simulated !== (gateway.kind === "simulated")) throw new BuyerError("stripe_failed", FAILED, 502);
  const { stripeCheckoutSessionId: sessionId } = open;
  if (sessionId) {
    const s = await gateway.retrieveCheckoutSession(sessionId);
    if (s.status === "open" && s.paymentStatus !== "paid" && s.url && open.expiresAt > now) return { url: s.url };
    if (s.status === "complete" || s.paymentStatus === "paid") {
      const { state } = await finalizeMarketPayment(gateway, sessionId);
      if (state !== "not_charged") return { paid: true };
      return null;
    }
  } else if (Date.now() - open.createdAt.getTime() < OPENING_MS) {
    throw new BuyerError("opening", "We're already opening the payment page. Try again in half a minute.");
  }
  const closed = await closeBalancePayment(orderId, "replaced", { loadGateway: async () => gateway, by, now });
  if (closed.paid > 0) return { paid: true };
  if (closed.left.length > 0) throw new BuyerError("stripe_failed", FAILED, 502);
  return null;
}

/** Stripe's page for the balance, never open past the time it's due. Doesn't look at the marketplace switches. */
export async function payBalance(a: PayBalance, deps: { gateway: StripeGateway; automaticTax: boolean; now?: Date }): Promise<BalancePage> {
  const { gateway } = deps;
  const now = deps.now ?? new Date();
  const mine = { buyerId: a.buyer.id };
  const simulated = gateway.kind === "simulated";
  const origin = stripeReturnOrigin();
  // Checked before Stripe hears anything, and again under the lock.
  const check = (b: Awaited<ReturnType<typeof lockBooking>>): number => {
    if (b.status !== "AWAITING_BALANCE" || b.balanceDueAt === null) throw notNow(b.status);
    assertSettled(b);
    if (b.order.simulated !== simulated) throw new BuyerError("stripe_failed", FAILED, 502);
    const ends = balancePageEnds(now, b.balanceDueAt);
    if (ends === null) throw new BuyerError("balance_too_late", "It's too close to the time this was due, so we can't open a payment page any more. Message the seller.");
    return ends;
  };
  const orderId = await db.$transaction(async (tx) => {
    const b = await lockBooking(tx, a.bookingId, mine);
    // A page that's still open can be used up to the end, however little time is left.
    const open = await tx.marketPayment.count({ where: { orderId: b.orderId, ...OPEN } });
    if (open === 0) check(b);
    return b.orderId;
  });
  const earlier = await earlierPage(gateway, orderId, a.by, now);
  if (earlier) return earlier;

  const made = await db.$transaction(async (tx) => {
    const b = await lockBooking(tx, a.bookingId, mine);
    const ends = check(b);
    if ((await tx.marketPayment.count({ where: { orderId: b.orderId, kind: "BALANCE", status: { in: ["OPEN", "PAID"] } } })) > 0) throw new BuyerError("opening", "We're already opening the payment page. Try again in half a minute.");
    const last = await tx.marketPayment.findFirstOrThrow({ where: { orderId: b.orderId }, orderBy: { attempt: "desc" }, select: { attempt: true } });
    const payment = await tx.marketPayment.create({
      data: { orderId: b.orderId, kind: "BALANCE", attempt: last.attempt + 1, status: "OPEN", amountCents: b.balanceCents, totalCents: b.balanceCents, simulated, expiresAt: new Date(ends * 1000) },
    });
    const line = await tx.marketOrderLine.findUniqueOrThrow({
      where: { id: b.orderLine.id },
      select: { id: true, titleSnapshot: true, listing: { select: { taxCode: true, category: { select: { taxCode: true, parent: { select: { taxCode: true } } } } } }, subOrder: { select: { order: { select: { id: true, transferGroup: true } } } } },
    });
    await marketAuditTx(tx, "market.booking.balance_payment_opened", { ...a.by, resource: "Booking", resourceId: b.id, metadata: { orderId: b.orderId, paymentId: payment.id, amountCents: b.balanceCents, expiresAt: payment.expiresAt, simulated } });
    return { payment, line, order: line.subOrder.order, ends };
  });
  const { payment, line, order, ends } = made;
  const page = origin + bookingPath(a.bookingId);
  const url = await openPaymentPage(gateway, { order, payment }, {
    lines: [{ name: "Balance: " + line.titleSnapshot, unitAmountCents: payment.amountCents, quantity: 1, taxCode: taxCodeFor(line.listing), metadata: { marketLineId: line.id } }],
    customerEmail: a.buyer.email,
    successUrl: page + "?checkout=success",
    cancelUrl: page,
    expiresAt: ends,
    collectShippingAddress: false,
    automaticTax: deps.automaticTax,
    discount: null,
    userId: a.buyer.id,
    failed: FAILED,
    idempotencyKey: idempotencyKeyFor("balance", a.bookingId, payment.attempt),
  }).catch((err) => {
    console.error("[market] balance page not opened:", a.bookingId, errorKind(err));
    throw err;
  });
  return { url };
}
