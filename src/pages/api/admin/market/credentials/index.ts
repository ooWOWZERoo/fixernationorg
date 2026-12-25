import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { badInput, requireMarketAdmin } from "@/lib/market/admin-api";
import { CREDENTIAL_TABS, listCredentialAttention, listCredentialsForAdmin, loadCredentialPolicy } from "@/lib/market/credentials";

const querySchema = z.object({ tab: z.enum(CREDENTIAL_TABS).default("SUBMITTED"), page: z.coerce.number().int().min(1).max(10_000).default(1) });

// GET: credentials by tab (waiting for a check, verified, closed), whether credentials are open, and live listings
// in credential-required categories whose seller no longer has one. Any admin.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const actor = await requireMarketAdmin(req, res);
  if (!actor) return;
  const parsed = querySchema.safeParse({ tab: req.query.tab || undefined, page: req.query.page || undefined });
  if (!parsed.success) return badInput(res, parsed.error);
  const [list, policy, attention] = await Promise.all([listCredentialsForAdmin(parsed.data), loadCredentialPolicy(), listCredentialAttention()]);
  return res.status(200).json({ ...list, policy, attention });
}
