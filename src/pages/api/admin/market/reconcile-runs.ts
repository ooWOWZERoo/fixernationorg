import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { db } from "@/lib/db";
import { auditBy, badInput, requireMarketAdmin, sendRuleError } from "@/lib/market/admin-api";
import { reconcileDay } from "@/lib/market/reconcile-daily";
import { environmentNow, listRuns } from "@/lib/market/reconcile-runs";

export const config = { maxDuration: 60 };

const querySchema = z.object({ page: z.coerce.number().int().min(1).max(10_000).default(1), id: z.string().min(1).max(100).optional() });
const bodySchema = z.object({ day: z.string().max(20) }).strict();

// GET: every check of the ledger against Stripe on this site, newest first, or one saved report with ?id=. Any admin.
// POST { day }: "Run for a day". Super Admin only. It changes no money. A check that fails is saved as failed.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const actor = await requireMarketAdmin(req, res, { superAdminOnly: req.method === "POST" });
  if (!actor) return;

  if (req.method === "GET") {
    const parsed = querySchema.safeParse(req.query);
    if (!parsed.success) return badInput(res, parsed.error);
    if (!parsed.data.id) return res.status(200).json(await listRuns(parsed.data.page));
    const run = await db.marketReconcileRun.findFirst({ where: { id: parsed.data.id, environment: environmentNow() } });
    if (!run) return res.status(404).json({ error: "That check doesn't exist." });
    return res.status(200).json({ run });
  }

  const parsed = bodySchema.safeParse(req.body);
  if (!parsed.success) return badInput(res, parsed.error);
  try {
    return res.status(200).json(await reconcileDay({ day: parsed.data.day, by: auditBy(req, actor) }));
  } catch (err) {
    return sendRuleError(res, err);
  }
}
