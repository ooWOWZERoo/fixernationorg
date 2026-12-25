import type { NextApiRequest, NextApiResponse } from "next";
import { db } from "@/lib/db";
import { escapeLike } from "@/lib/market/listing-search-core";
import { sellerRequest } from "@/lib/market/seller-api";

// GET ?q=: places a service can cover, for the service-area picker. Reads only; 20 at a time.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const who = await sellerRequest(req, res);
  if (!who) return;
  const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 60) : "";
  if (q.length < 2) return res.status(200).json({ territories: [] });
  const territories = await db.territory.findMany({
    where: { status: { not: "INACTIVE" }, scope: { in: ["ZIP", "CITY", "COUNTY", "STATE"] }, name: { contains: escapeLike(q), mode: "insensitive" } },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    take: 20,
    select: { id: true, name: true, scope: true },
  });
  return res.status(200).json({ territories });
}
