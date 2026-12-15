import type { NextApiRequest, NextApiResponse } from "next";
import { db } from "@/lib/db";

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).end();
  }

  const note = await db.releaseNote.findFirst({
    where: { publishedAt: { not: null } },
    orderBy: { publishedAt: "desc" },
    select: { id: true, slug: true, publishedAt: true },
  });

  // Browser-only cache (no s-maxage), so an unpublish takes effect within a minute.
  res.setHeader("Cache-Control", "public, max-age=60");
  return res.status(200).json(note ?? null);
}
