import type { NextApiRequest, NextApiResponse } from "next";
import { db } from "@/lib/db";
import { isMarketLinkShown } from "@/lib/market/flags";

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).end();
  }

  const [setting, marketLink] = await Promise.all([db.setting.findUnique({ where: { key: "site_logo_url" } }), isMarketLinkShown()]);

  res.setHeader("Cache-Control", "public, max-age=300, stale-while-revalidate=3600");
  return res.status(200).json({ logoUrl: setting?.value || null, marketLink });
}
