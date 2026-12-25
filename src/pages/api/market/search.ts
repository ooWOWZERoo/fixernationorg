import type { NextApiRequest, NextApiResponse } from "next";
import { requireMarketApi } from "@/lib/market/gate";
import { parseSearchParams } from "@/lib/market/storefront-core";
import { searchLimited, searchPublic, showTestSellers } from "@/lib/market/storefront";

// Public search over approved listings. GET only, newest first, no sort choice, 24 per page at most.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (!(await requireMarketApi(req, res))) return;
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");

  if (await searchLimited(req)) {
    res.setHeader("Retry-After", "60");
    return res.status(429).json({ error: "Too many searches. Wait a minute and try again." });
  }

  const parsed = parseSearchParams(req.query);
  if (!parsed.ok) return res.status(400).json({ error: "That search didn't work. Searches can be up to 100 characters." });

  const r = await searchPublic(parsed.value, await showTestSellers(req, res));
  return res.status(200).json({ listings: r.cards, total: r.total, page: r.page, pageSize: r.pageSize, pages: r.pages });
}
