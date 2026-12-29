import type { NextApiRequest, NextApiResponse } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { sendBuyerError } from "@/lib/market/checkout-api";
import { BuyerError } from "@/lib/market/errors";
import { requireCheckoutApi } from "@/lib/market/gate";
import { getGateway } from "@/lib/market/gateway";
import { loadPromo, publicQuote, quoteMarketCart, shortVariantIds, type Promo } from "@/lib/market/quote";
import { cartSellerIds, isRehearsalActive, rehearsalDecision } from "@/lib/market/rehearsal";
import { CHECKOUT_NOT_OPEN } from "@/lib/market/rehearsal-core";
import { freeHeldStock } from "@/lib/market/reservations";

// POST: today's prices and problems for a cart. Works signed out. The only thing it can change is
// stock held by checkouts that are over, or the buyer's own unfinished ones, when an item looks sold out.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (!(await requireCheckoutApi(req, res))) return;
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const session = await getServerSession(req, res, authOptions);
  const buyerId = session?.user?.id ?? null;
  const rl = await checkRateLimit("mkt-quote:" + (buyerId ?? getClientIp(req)), 20, 60_000);
  if (!rl.allowed) {
    res.setHeader("Retry-After", "60");
    return res.status(429).json({ error: "That's a lot of changes at once. Wait a minute and try again." });
  }
  const { items, promoCode } = (req.body ?? {}) as { items?: unknown; promoCode?: unknown };
  if (promoCode !== undefined && (typeof promoCode !== "string" || promoCode.length > 40)) return res.status(400).json({ error: "That promo code isn't right." });

  try {
    // A bad code is reported beside the prices, so the buyer can fix it without losing the page.
    let promo: Promo | null = null;
    let promoProblem: string | null = null;
    try {
      promo = await loadPromo(promoCode);
    } catch (err) {
      if (!(err instanceof BuyerError)) throw err;
      promoProblem = err.message;
    }
    const gateway = await getGateway();
    const run = () => quoteMarketCart(items, { buyerId, simulated: gateway.kind === "simulated", promo, now: new Date() });
    let quote = await run();
    const short = shortVariantIds(quote);
    if (short.length > 0 && (await freeHeldStock({ variantIds: short, buyerId, loadGateway: async () => gateway }))) quote = await run();
    // In a rehearsal, a cart that couldn't be paid for gets no total. Checkout checks again.
    if (await isRehearsalActive()) {
      const decision = await rehearsalDecision(buyerId, await cartSellerIds(items));
      if (decision && !decision.allowed) quote = { ...quote, problem: CHECKOUT_NOT_OPEN, sellable: null };
    }
    return res.status(200).json({ ...publicQuote(quote), ...(promoProblem ? { promoProblem } : {}) });
  } catch (err) {
    return sendBuyerError(res, "cart quote", err);
  }
}
