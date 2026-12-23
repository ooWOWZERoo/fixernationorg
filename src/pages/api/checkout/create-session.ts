import { siteOrigin } from "@/lib/site-origin";
import type { NextApiRequest, NextApiResponse } from "next";
import { getServerSession } from "next-auth";
import { z } from "zod";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { getStripe, isMissingStripeCustomer } from "@/lib/stripe";
import {
  normalizePromoCode,
  validatePromoCode,
  PROMO_CODE_INVALID_MESSAGE,
  type ValidatedPromoCode,
} from "@/lib/promo-codes";
import Stripe from "stripe";
import { trackOutcome } from "@/lib/analytics/track-outcome";

const bodySchema = z.object({
  priceId: z.string().min(1),
  promoCode: z.string().max(40).optional(),
});

type MembershipDb = {
  userMembership: {
    findUnique: (a: unknown) => Promise<{ stripeSubscriptionId: string | null; status: string } | null>;
  };
};

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const session = await getServerSession(req, res, authOptions);
  if (!session?.user?.id) {
    return res.status(401).json({ error: "Sign in to continue" });
  }

  const parsed = bodySchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "priceId is required" });
  }

  const price = await db.price.findUnique({
    where: { id: parsed.data.priceId, active: true },
    select: {
      id: true,
      interval: true,
      amount: true,
      currency: true,
      trialDays: true,
      membershipRole: true,
      stripePriceId: true,
      product: { select: { name: true, stripeProductId: true } },
    },
  });

  if (!price) {
    return res.status(404).json({ error: "Price not found" });
  }

  if (!price.stripePriceId) {
    return res.status(400).json({ error: "This plan is not yet available for purchase. Please contact support." });
  }

  let promo: ValidatedPromoCode | null = null;
  const rawPromo = normalizePromoCode(parsed.data.promoCode);
  if (rawPromo) {
    promo = await validatePromoCode(rawPromo);
    if (!promo) {
      return res.status(400).json({ error: PROMO_CODE_INVALID_MESSAGE });
    }
  }

  const user = await db.user.findUnique({
    where: { id: session.user.id },
    select: { id: true, email: true, stripeCustomerId: true },
  });
  if (!user) return res.status(404).json({ error: "User not found" });

  // Check if user already has an active subscription
  const membershipDb = db as never as MembershipDb;
  const existing = await membershipDb.userMembership.findUnique({
    where: { userId: user.id } as unknown as Record<string, unknown>,
  });
  if (existing && (existing.status === "ACTIVE" || existing.status === "TRIALING")) {
    return res.status(409).json({ error: "You already have an active membership. Manage it from your billing page." });
  }

  const stripe = getStripe();
  const baseUrl = siteOrigin();
  const nnUser = user;
  const nnPrice = price;
  const nnPromo = promo;

  async function createFreshCustomer(): Promise<string> {
    const customer = await stripe.customers.create({
      email: nnUser.email ?? undefined,
      metadata: { userId: nnUser.id },
    });
    await db.user.update({ where: { id: nnUser.id }, data: { stripeCustomerId: customer.id } });
    return customer.id;
  }

  const isSubscription = price.interval === "MONTHLY" || price.interval === "ANNUAL";

  function buildSessionParams(customerId: string): Stripe.Checkout.SessionCreateParams {
    // Affiliate attribution rides on subscription_data.metadata — the
    // top-level metadata bag is already used for other lookups.
    const subMetadata = {
      userId: nnUser.id,
      priceId: nnPrice.id,
      ...(nnPromo ? { promoCode: nnPromo.code, affiliateId: nnPromo.affiliateId } : {}),
    };

    return {
      customer: customerId,
      mode: isSubscription ? "subscription" : "payment",
      payment_method_types: ["card"],
      line_items: [{ price: nnPrice.stripePriceId!, quantity: 1 }],
      ...(nnPromo ? { discounts: [{ coupon: nnPromo.stripeCouponId }] } : {}),
      ...(isSubscription && nnPrice.trialDays
        ? { subscription_data: { trial_period_days: nnPrice.trialDays, metadata: subMetadata } }
        : isSubscription
        ? { subscription_data: { metadata: subMetadata } }
        : {}),
      metadata: { userId: nnUser.id, priceId: nnPrice.id },
      success_url: `${baseUrl}/account/billing?checkout=success`,
      cancel_url: `${baseUrl}/join?checkout=cancelled`,
    };
  }

  try {
    const actualPrice=await stripe.prices.retrieve(nnPrice.stripePriceId!);
    if(!actualPrice.active || actualPrice.unit_amount!==nnPrice.amount || actualPrice.currency!==nnPrice.currency.toLowerCase()) {
      return res.status(400).json({error:"This plan price is being updated. Please contact support."});
    }
    // Create or reuse Stripe Customer
    let stripeCustomerId = nnUser.stripeCustomerId ?? (await createFreshCustomer());

    let checkoutSession: Stripe.Checkout.Session;
    try {
      checkoutSession = await stripe.checkout.sessions.create(buildSessionParams(stripeCustomerId));
    } catch (err) {
      // A customer ID saved under a different Stripe mode (e.g. a leftover
      // test-mode ID after a live-mode key rotation) doesn't exist from the
      // live API's point of view -- self-heal by minting a fresh customer
      // and retrying once, instead of leaving the user stuck permanently.
      if (!isMissingStripeCustomer(err)) throw err;
      stripeCustomerId = await createFreshCustomer();
      checkoutSession = await stripe.checkout.sessions.create(buildSessionParams(stripeCustomerId));
    }

    // Insights: record that checkout really opened, against the visit it came from. Never throws.
    await trackOutcome({ name: "checkout_started", sourceKey: checkoutSession.id, req, userId: user.id, email: user.email });

    return res.status(200).json({ url: checkoutSession.url });
  } catch (err) {
    console.error("[checkout/create-session] Stripe error:", err);
    return res.status(500).json({ error: "Something went wrong starting checkout. Please try again or contact support." });
  }
}

