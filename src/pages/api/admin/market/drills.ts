import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { auditBy, badInput, requireMarketAdmin, sendRuleError } from "@/lib/market/admin-api";
import { listDrillRuns, recordDrill } from "@/lib/market/drills";
import { DRILL_IDS } from "@/lib/market/drills-core";
import { db } from "@/lib/db";

const bodySchema = z.object({
  drill: z.enum(DRILL_IDS),
  result: z.enum(["PASS", "FAIL"]),
  orderRef: z.string().max(100).nullish(),
  notes: z.string().trim().min(5, "Say what you saw, in at least 5 characters.").max(4000),
}).strict();

// GET: the drill history, newest first (any admin). POST: add a result (Super Admin only).
// Results can't be changed or deleted, and the server works out the site and the Stripe mode. It runs nothing and never calls Stripe.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const actor = await requireMarketAdmin(req, res, { superAdminOnly: req.method === "POST" });
  if (!actor) return;

  if (req.method === "POST") {
    const parsed = bodySchema.safeParse(req.body);
    if (!parsed.success) return badInput(res, parsed.error);
    const { drill, result, notes, orderRef = null } = parsed.data;
    try {
      await recordDrill({ drill, result, notes, orderRef, by: { ...auditBy(req, actor), actor: { id: actor.id, email: actor.email, adminRole: actor.adminRole } } });
    } catch (err) {
      return sendRuleError(res, err);
    }
  }
  const runs = await listDrillRuns();
  const people = await db.user.findMany({ where: { id: { in: [...new Set(runs.map((r) => r.ranBy))] } }, select: { id: true, name: true, email: true } });
  const who = new Map(people.map((p) => [p.id, p.name ?? p.email]));
  return res.status(req.method === "POST" ? 201 : 200).json({ runs: runs.map((r) => ({ ...r, ranBy: who.get(r.ranBy) ?? r.ranBy })) });
}
