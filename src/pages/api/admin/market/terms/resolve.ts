import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { db } from "@/lib/db";
import { requireStaff } from "@/lib/analytics/admin-auth";
import { badInput } from "@/lib/market/admin-api";
import { TermsNotConfiguredError } from "@/lib/market/errors";
import { resolveSellerTerms } from "@/lib/market/terms-store";

const querySchema = z.object({ sellerId: z.string().min(1).max(64) });

// GET ?sellerId=: the terms in effect for a seller right now, and the rows they came from. Any admin.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }
  if (!(await requireStaff(req, res))) return;
  const parsed = querySchema.safeParse(req.query);
  if (!parsed.success) return badInput(res, parsed.error);
  const seller = await db.seller.findUnique({ where: { id: parsed.data.sellerId }, select: { id: true, tier: true } });
  if (!seller) return res.status(404).json({ error: "That seller doesn't exist." });
  try {
    const at = new Date();
    const { terms, sources, rows } = await resolveSellerTerms(seller, at);
    return res.status(200).json({ seller, at, terms, sources, rows });
  } catch (err) {
    if (err instanceof TermsNotConfiguredError) {
      return res.status(409).json({ error: "No global terms are in effect yet. A Super Admin needs to add them first.", code: err.code });
    }
    throw err;
  }
}
