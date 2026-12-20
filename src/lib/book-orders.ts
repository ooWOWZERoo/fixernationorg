import { db } from "@/lib/db";
import { enrollInJourneys } from "@/lib/automation";
import { findFormatForPrice } from "@/lib/book-formats";

// UserMembership isn't known to the local Prisma client yet (regenerates on
// the next Vercel build) — cast at the call site per project convention.
type MembershipDb = {
  userMembership: {
    upsert: (a: unknown) => Promise<unknown>;
  };
};

const GIFT_MEMBERSHIP_PRODUCT_SLUG = "free-90-day-book-gift";

// Grants the same free 90-day gift membership the book's in-cover QR code
// grants (src/pages/api/redeem.ts) — a direct on-site purchase gets the
// membership automatically, no physical code needed. Shared by the real
// Stripe webhook (src/pages/api/webhooks/stripe.ts) and the admin test-grant
// flow below, so both paths behave identically downstream.
export async function grantFreeBookGiftMembership(userId: string): Promise<void> {
  const giftPrice = await db.price.findFirst({
    where: { product: { slug: GIFT_MEMBERSHIP_PRODUCT_SLUG } },
    select: { id: true, membershipRole: true },
  });
  if (!giftPrice || !giftPrice.membershipRole) return;

  const grantedRole = giftPrice.membershipRole;
  const currentPeriodEnd = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000);

  await db.$transaction(async (tx) => {
    await tx.user.update({ where: { id: userId }, data: { role: grantedRole } });
    const membershipTx = tx as never as MembershipDb;
    await membershipTx.userMembership.upsert({
      where: { userId } as unknown as Record<string, unknown>,
      create: {
        userId,
        priceId: giftPrice.id,
        source: "GIFT_CODE",
        status: "ACTIVE",
        currentPeriodEnd,
      },
      update: {
        priceId: giftPrice.id,
        source: "GIFT_CODE",
        status: "ACTIVE",
        currentPeriodEnd,
        stripeSubscriptionId: null,
        cancelAtPeriodEnd: false,
        trialEnd: null,
        updatedAt: new Date(),
      },
    } as unknown as Record<string, unknown>);
  });

  enrollInJourneys({ trigger: "ROLE_CHANGE", userId, triggerConfig: { role: grantedRole, source: "GIFT_CODE" } }).catch(() => {});
}

// BookOrder/BookOrderSource aren't known to the local Prisma client yet
// (regenerates on the next Vercel build) — cast at the call site per
// project convention.
type BookOrderDb = {
  bookOrder: {
    create: (a: unknown) => Promise<{ id: string }>;
  };
};

export class AdminGrantBookOrderError extends Error {}

// The admin-test equivalent of a real $0-collected book purchase: creates a
// PAID BookOrder with no Stripe involvement at all, then replicates the
// exact same downstream side effects a real checkout.session.completed
// webhook delivery would (free gift membership, purchase-receipt journey) --
// so testing with this never diverges from what a real buyer experiences.
// Deliberately skips affiliate commission attribution: there's no real
// promo code or sale behind a test grant.
export async function grantAdminTestBookOrder({
  userId,
  priceId,
}: {
  userId: string;
  priceId: string;
}): Promise<{ bookOrderId: string; productName: string }> {
  const price = await db.price.findUnique({
    where: { id: priceId },
    select: { id: true, active: true, productId: true, interval: true, product: { select: { name: true, type: true } } },
  });
  if (!price) throw new AdminGrantBookOrderError("That price no longer exists.");
  if (price.product.type !== "BOOK") throw new AdminGrantBookOrderError("That price isn't for a book.");
  if (price.interval !== "ONE_TIME") throw new AdminGrantBookOrderError("That price isn't a one-time book purchase.");
  if ((await findFormatForPrice(price.id)) === "DIGITAL") {
    throw new AdminGrantBookOrderError("The Kindle edition is Amazon-only -- there's nothing to fulfill on-site.");
  }

  const bookOrderDb = db as never as BookOrderDb;
  const bookOrder = await bookOrderDb.bookOrder.create({
    data: {
      userId,
      productId: price.productId,
      priceId: price.id,
      status: "PAID",
      source: "ADMIN_GRANT",
      amountPaid: 0,
      stripeCheckoutSessionId: `admin_grant_${userId}_${Date.now()}`,
    },
  });

  await grantFreeBookGiftMembership(userId);
  enrollInJourneys({ trigger: "BOOK_PURCHASED" as never, userId }).catch(() => {});

  return { bookOrderId: bookOrder.id, productName: price.product.name };
}
