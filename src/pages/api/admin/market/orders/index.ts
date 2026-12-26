import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { requireStaff } from "@/lib/analytics/admin-auth";
import { badInput } from "@/lib/market/admin-api";
import { loadAdminOrders } from "@/lib/market/order-views";

const querySchema = z.object({ view: z.enum(["all", "review", "overdue"]).default("all"), page: z.coerce.number().int().min(1).max(10_000).default(1) });

// GET: marketplace orders, newest first. ?view=review has the ones someone needs to look at, and ?view=overdue the bookings no seller has said the outcome of. Any admin. Read-only.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }
  if (!(await requireStaff(req, res))) return;
  const parsed = querySchema.safeParse(req.query);
  if (!parsed.success) return badInput(res, parsed.error);
  return res.status(200).json(await loadAdminOrders(parsed.data));
}
