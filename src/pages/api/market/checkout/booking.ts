import type { NextApiRequest, NextApiResponse } from "next";
import { getServerSession } from "next-auth";
import { z } from "zod";
import { getClientIp } from "@/lib/audit";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { checkRateLimit } from "@/lib/rate-limit";
import { badInput } from "@/lib/market/admin-api";
import { startBookingCheckout } from "@/lib/market/booking-checkout";
import { sendBuyerError } from "@/lib/market/checkout-api";
import { getMarketFlags } from "@/lib/market/flags";
import { requireBookingApi, requireCheckoutApi } from "@/lib/market/gate";
import { getGateway } from "@/lib/market/gateway";
import { requireRehearsal } from "@/lib/market/rehearsal";

const cents = z.number().int().min(0).max(100_000_000);
const bodySchema = z
  .object({
    listingId: z.string().min(1).max(100),
    startAt: z.string().datetime({ message: "Pick a time." }),
    // Checked by validateServiceAddress(), which knows the seller's service area.
    address: z.record(z.unknown()),
    promoCode: z.string().max(40).nullish(),
    expectedPriceCents: cents,
    expectedDepositCents: cents,
    expectedCancelFreeHours: z.number().int().min(0).max(100_000).optional(),
    termsDocumentId: z.string().min(1).max(100),
    termsBodyHash: z.string().regex(/^[0-9a-f]{64}$/),
    agreed: z.literal(true, { errorMap: () => ({ message: "Tick the box to say you agree to the buyer terms." }) }),
  })
  .strict();

// POST: hold a time and return the page to pay its deposit on. Needs both the checkout and the booking switch.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (!(await requireCheckoutApi(req, res)) || !(await requireBookingApi(req, res))) return;
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const session = await getServerSession(req, res, authOptions);
  const userId = session?.user?.id;
  if (!userId) return res.status(401).json({ error: "Sign in to book." });
  // Shared with the goods checkout: both hold something each time.
  const rl = await checkRateLimit("mkt-checkout:" + userId, 20, 60_000);
  if (!rl.allowed) {
    res.setHeader("Retry-After", "60");
    return res.status(429).json({ error: "That's a lot of tries. Wait a minute and try again." });
  }
  const parsed = bodySchema.safeParse(req.body);
  if (!parsed.success) return badInput(res, parsed.error);

  try {
    const buyer = await db.user.findUnique({ where: { id: userId }, select: { id: true, email: true } });
    if (!buyer) return res.status(401).json({ error: "Sign in to book." });
    // The sellers are checked where the order is made.
    await requireRehearsal({ buyerId: buyer.id, ip: getClientIp(req) });
    const [gateway, flags] = await Promise.all([getGateway(), getMarketFlags()]);
    const { listingId, startAt, address, promoCode, expectedPriceCents, expectedDepositCents, expectedCancelFreeHours, termsDocumentId, termsBodyHash } = parsed.data;
    const result = await startBookingCheckout(
      {
        listingId, startAt: new Date(startAt), address, promoCode: promoCode ?? null, expectedPriceCents, expectedDepositCents, expectedCancelFreeHours,
        terms: { documentId: termsDocumentId, bodyHash: termsBodyHash },
        buyer,
        by: { actor: { id: buyer.id, email: buyer.email }, ip: getClientIp(req) },
        userAgent: req.headers["user-agent"]?.slice(0, 500) ?? null,
      },
      { gateway, automaticTax: flags.automaticTax },
    );
    return res.status(201).json(result);
  } catch (err) {
    return sendBuyerError(res, "booking checkout", err, "Booking isn't working right now, and you haven't been charged. Try again later.");
  }
}
