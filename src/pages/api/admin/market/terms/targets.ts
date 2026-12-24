import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { db } from "@/lib/db";
import { requireStaff } from "@/lib/analytics/admin-auth";
import { badInput } from "@/lib/market/admin-api";
import { escapeLike } from "@/lib/market/listing-search-core";

const LIMIT = 10;

const querySchema = z.object({
  scope: z.enum(["CATEGORY", "PRODUCT"]),
  q: z.string().trim().max(120).default(""),
  id: z.string().min(1).max(64).optional(),
});

// GET ?scope=&q= or &id=: the categories or listings a terms version can apply to. Any admin. Any status, so terms can be set before a listing goes live.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }
  if (!(await requireStaff(req, res))) return;
  const parsed = querySchema.safeParse(req.query);
  if (!parsed.success) return badInput(res, parsed.error);
  const { scope, q, id } = parsed.data;
  const match = { contains: escapeLike(q), mode: "insensitive" as const };

  if (scope === "CATEGORY") {
    const rows = await db.marketCategory.findMany({
      where: id ? { id } : q ? { OR: [{ name: match }, { slug: match }] } : {},
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }, { id: "asc" }],
      take: LIMIT,
      select: { id: true, name: true, active: true, parent: { select: { name: true } } },
    });
    const targets = rows.map((r) => ({ id: r.id, name: r.name, detail: [r.parent ? "in " + r.parent.name : null, r.active ? null : "hidden"].filter(Boolean).join(", ") }));
    return res.status(200).json({ targets });
  }

  const rows = await db.marketListing.findMany({
    where: id ? { id } : q ? { OR: [{ title: match }, { slug: match }, { seller: { displayName: match } }] } : {},
    orderBy: [{ title: "asc" }, { id: "asc" }],
    take: LIMIT,
    select: { id: true, title: true, seller: { select: { displayName: true } } },
  });
  return res.status(200).json({ targets: rows.map((r) => ({ id: r.id, name: r.title, detail: "by " + r.seller.displayName })) });
}
