import type { NextApiRequest, NextApiResponse } from "next";
import { getServerSession } from "next-auth";
import { z } from "zod";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { sendRuleError } from "@/lib/market/admin-api";
import { payAffiliateCommissions } from "@/lib/market/commission";

export const config = { maxDuration: 60 };

const schema = z.object({
  affiliateId: z.string().min(1).max(100),
  expectedCents: z.number().int(),
  payoutBatchId: z.string().max(100).optional(),
  reference: z.string().max(200).optional(),
});

/** Records one payment for everything an affiliate is owed, less what refunds took back. It doesn't send any money. */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const session = await getServerSession(req, res, authOptions);
  if (!session || !["ADMIN", "SUPER_ADMIN"].includes(session.user.adminRole)) return res.status(403).json({ error: "Forbidden" });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid request", issues: parsed.error.flatten() });

  try {
    const result = await db.$transaction(
      (tx) => payAffiliateCommissions(tx, { ...parsed.data, includeMarket: session.user.adminRole === "SUPER_ADMIN" }, { id: session.user.id, email: session.user.email }),
      { timeout: 40_000, maxWait: 10_000 },
    );
    if (!result.ok) {
      const which = result.description ? ` (${result.description})` : "";
      return res.status(409).json({ error: `This affiliate is now part of a seller's team or shares its payout account, so one commission${which} can't be paid. Nothing was recorded. Reverse that one, then try again.`, code: result.reason });
    }
    return res.status(200).json({ paidCents: result.paidCents, rowIds: result.rowIds });
  } catch (err) {
    return sendRuleError(res, err);
  }
}
