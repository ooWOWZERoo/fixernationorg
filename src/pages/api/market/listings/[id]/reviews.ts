import type { NextApiRequest, NextApiResponse } from "next";
import { pageParam } from "@/lib/market/case-api";
import { requireMarketApi } from "@/lib/market/gate";
import { loadListingReviews } from "@/lib/market/reviews";
import { showTestSellers } from "@/lib/market/storefront";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

// Per address, the same as open times for a service.
const READ_LIMIT = { max: 60, windowMs: 60_000 };

// GET: the published reviews of a listing, ten at a time, newest first. The [id] is the listing's public web address,
// as for reports. No sign-in needed, but it's never cached for others because an admin sees test shops too. The rating never changes the order or what shows, and no one's account id is in it.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "private, no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }
  if (!(await requireMarketApi(req, res))) return;
  const rl = await checkRateLimit("market-reviews:" + getClientIp(req), READ_LIMIT.max, READ_LIMIT.windowMs);
  if (!rl.allowed) {
    res.setHeader("Retry-After", "60");
    return res.status(429).json({ error: "Too many requests. Wait a minute and try again." });
  }
  const slug = typeof req.query.id === "string" ? req.query.id : "";
  if (slug.length === 0 || slug.length > 120) return res.status(404).json({ error: "That listing isn't available." });
  const data = await loadListingReviews(slug, await showTestSellers(req, res), pageParam(req.query.page));
  if (!data) return res.status(404).json({ error: "Not found" });
  return res.status(200).json(data);
}
