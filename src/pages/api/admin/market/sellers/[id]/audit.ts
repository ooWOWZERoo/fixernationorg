import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { db } from "@/lib/db";
import { requireStaff } from "@/lib/analytics/admin-auth";
import { badInput } from "@/lib/market/admin-api";

const PAGE_SIZE = 25;
const querySchema = z.object({ page: z.coerce.number().int().min(1).max(10000).default(1) });

// GET: the marketplace audit entries about one seller, newest first: its own changes and its seller-level terms. Any admin.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }
  if (!(await requireStaff(req, res))) return;
  const parsed = querySchema.safeParse(req.query);
  if (!parsed.success) return badInput(res, parsed.error);
  const id = String(req.query.id);
  const seller = await db.seller.findUnique({ where: { id }, select: { id: true } });
  if (!seller) return res.status(404).json({ error: "That seller doesn't exist." });

  const where = {
    action: { startsWith: "market." },
    OR: [
      { resource: "Seller", resourceId: id },
      {
        resource: "CommercialTerms",
        AND: [{ metadata: { path: ["scope"], equals: "SELLER" } }, { metadata: { path: ["scopeRef"], equals: id } }],
      },
    ],
  };
  const [total, entries] = await Promise.all([
    db.auditLog.count({ where }),
    db.auditLog.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (parsed.data.page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      // No ip address: the timeline is for what changed and who changed it.
      select: { id: true, action: true, actorEmail: true, metadata: true, createdAt: true },
    }),
  ]);
  return res.status(200).json({ entries, total, page: parsed.data.page, pageSize: PAGE_SIZE });
}
