import type { NextApiRequest, NextApiResponse } from "next";
import { pageParam } from "@/lib/market/case-api";
import { requireMarketApi } from "@/lib/market/gate";
import { loadListingReviews } from "@/lib/market/reviews";
import { showTestSellers } from "@/lib/market/storefront";

// GET: the published reviews of a listing, ten at a time, newest first. The [id] is the listing's public web address,
// as for reports. No sign-in needed, but it's never cached for others because an admin sees test shops too. The rating never changes the order or what shows, and no one's account id is in it.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "private, no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }
  if (!(await requireMarketApi(req, res))) return;
  const slug = typeof req.query.id === "string" ? req.query.id : "";
  if (slug.length === 0 || slug.length > 120) return res.status(404).json({ error: "That listing isn't available." });
  const data = await loadListingReviews(slug, await showTestSellers(req, res), pageParam(req.query.page));
  if (!data) return res.status(404).json({ error: "Not found" });
  return res.status(200).json(data);
}
