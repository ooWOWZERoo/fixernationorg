import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { db } from "@/lib/db";
import { auditAs, badInput, requireMarketAdmin } from "@/lib/market/admin-api";
import { loadCommissionContext } from "@/lib/market/commission";
import { codeCheckReason, evaluateCommission } from "@/lib/market/commission-guard";
import { TermsNotConfiguredError } from "@/lib/market/errors";
import { feeCents } from "@/lib/market/money";
import { resolveSellerTerms } from "@/lib/market/terms-store";
import { normalizePromoCode, validatePromoCode } from "@/lib/promo-codes";

const bodySchema = z.object({ code: z.string().trim().min(1, "Enter a promo code.").max(60), sellerId: z.string().min(1, "Choose a seller.").max(64) }).strict();

/** The made-up sale used to show an amount. */
const SAMPLE_LIST_CENTS = 10_000;

// POST { code, sellerId }: would this code earn commission on this seller's items? Any admin. No sale is created, but every check is audited.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const actor = await requireMarketAdmin(req, res);
  if (!actor) return;
  const parsed = bodySchema.safeParse(req.body);
  if (!parsed.success) return badInput(res, parsed.error);

  const code = normalizePromoCode(parsed.data.code);
  const [promo, seller] = await Promise.all([
    code ? db.promoCode.findUnique({ where: { code }, select: { code: true, affiliateId: true, affiliate: { select: { user: { select: { name: true } } } } } }) : null,
    db.seller.findUnique({ where: { id: parsed.data.sellerId }, select: { id: true, displayName: true, tier: true } }),
  ]);
  if (!promo) return res.status(404).json({ error: "No promo code matches that." });
  if (!seller) return res.status(404).json({ error: "That seller doesn't exist." });

  let sample: { listCents: number; feeCents: number; commissionCapBps: number | null } | null = null;
  try {
    const { terms } = await resolveSellerTerms(seller);
    const fee = feeCents(SAMPLE_LIST_CENTS, terms.takeRateBps ?? 0, { minCents: terms.minFeeCents ?? undefined, maxCents: terms.maxFeeCents ?? undefined });
    sample = { listCents: SAMPLE_LIST_CENTS, feeCents: fee, commissionCapBps: terms.commissionCapBps };
  } catch (err) {
    if (!(err instanceof TermsNotConfiguredError)) throw err;
  }

  const context = await loadCommissionContext(db, { affiliateId: promo.affiliateId, sellerId: seller.id });
  const decision = context.affiliate && evaluateCommission({
    ...context.affiliate,
    buyerUserId: null, // there is no buyer in this check
    seller: context.seller,
    rule: context.rule,
    listCents: sample?.listCents ?? 0,
    feeCents: sample?.feeCents ?? 0,
    terms: { commissionCapBps: sample?.commissionCapBps ?? null },
  });
  // The same test checkout uses: switched on, started, not expired and not used up.
  const codeUsable = (await validatePromoCode(promo.code)) !== null;
  const reason = codeCheckReason(decision ? decision.blockedReason : "AFFILIATE_NOT_ACTIVE", codeUsable);
  const allowed = reason === null;

  await auditAs(req, actor, "market.commission.self_check", "PromoCode", promo.code, {
    result: allowed ? "allowed" : "blocked",
    reason,
    sellerId: seller.id,
    affiliateId: promo.affiliateId,
  });
  return res.status(200).json({
    code: promo.code,
    codeUsable,
    affiliateId: promo.affiliateId,
    affiliateName: promo.affiliate.user.name,
    sellerName: seller.displayName,
    allowed,
    reason,
    sample: sample && { listCents: sample.listCents, feeCents: sample.feeCents, commissionCents: allowed ? decision?.commissionCents ?? 0 : 0 },
  });
}
