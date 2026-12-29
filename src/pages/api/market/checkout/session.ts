import type { NextApiRequest, NextApiResponse } from "next";
import { getServerSession } from "next-auth";
import { z } from "zod";
import { getClientIp } from "@/lib/audit";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { checkRateLimit } from "@/lib/rate-limit";
import { badInput } from "@/lib/market/admin-api";
import { startMarketCheckout } from "@/lib/market/checkout";
import { sendBuyerError } from "@/lib/market/checkout-api";
import { getMarketFlags } from "@/lib/market/flags";
import { requireCheckoutApi } from "@/lib/market/gate";
import { getGateway } from "@/lib/market/gateway";
import { requireRehearsal } from "@/lib/market/rehearsal";

const bodySchema = z
  .object({
    // Checked properly by the quote, which reads ids and quantities only.
    items: z.array(z.unknown()).min(1, "Your cart is empty.").max(100),
    promoCode: z.string().max(40).nullish(),
    // What the page showed. Compared with our own total, never charged.
    expectedTotalCents: z.number().int().min(0).max(100_000_000),
    // The return terms the page showed.
    expectedReturnsHash: z.string().regex(/^[0-9a-f]{64}$/).nullish(),
    termsDocumentId: z.string().min(1).max(100),
    termsBodyHash: z.string().regex(/^[0-9a-f]{64}$/),
    agreed: z.literal(true, { errorMap: () => ({ message: "Tick the box to say you agree to the buyer terms." }) }),
  })
  .strict();

// POST: save the order, hold its stock and return the payment page. Sign-in required, no guest checkout (D11).
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (!(await requireCheckoutApi(req, res))) return;
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const session = await getServerSession(req, res, authOptions);
  const userId = session?.user?.id;
  if (!userId) return res.status(401).json({ error: "Sign in to check out." });
  const rl = await checkRateLimit("mkt-checkout:" + userId, 20, 60_000);
  if (!rl.allowed) {
    res.setHeader("Retry-After", "60");
    return res.status(429).json({ error: "That's a lot of tries. Wait a minute and try again." });
  }
  const parsed = bodySchema.safeParse(req.body);
  if (!parsed.success) return badInput(res, parsed.error);

  try {
    const buyer = await db.user.findUnique({ where: { id: userId }, select: { id: true, email: true } });
    if (!buyer) return res.status(401).json({ error: "Sign in to check out." });
    // The sellers are checked where the order is made.
    await requireRehearsal({ buyerId: buyer.id, ip: getClientIp(req) });
    const [gateway, flags] = await Promise.all([getGateway(), getMarketFlags()]);
    const { url, orderId } = await startMarketCheckout(
      {
        items: parsed.data.items,
        promoCode: parsed.data.promoCode ?? null,
        expectedTotalCents: parsed.data.expectedTotalCents,
        expectedReturnsHash: parsed.data.expectedReturnsHash ?? null,
        terms: { documentId: parsed.data.termsDocumentId, bodyHash: parsed.data.termsBodyHash },
        buyer,
        by: { actor: { id: buyer.id, email: buyer.email }, ip: getClientIp(req) },
        userAgent: req.headers["user-agent"]?.slice(0, 500) ?? null,
      },
      { gateway, automaticTax: flags.automaticTax },
    );
    return res.status(201).json({ url, orderId });
  } catch (err) {
    return sendBuyerError(res, "checkout", err);
  }
}
