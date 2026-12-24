import type { NextApiRequest, NextApiResponse } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { isMarketEnabled } from "@/lib/market/flags";

// GET: should the account menu show Seller? Answers false rather than 404 when
// the marketplace is off, because every account page asks.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "private, no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }
  if (!(await isMarketEnabled())) return res.status(200).json({ show: false });
  const session = await getServerSession(req, res, authOptions);
  const userId = session?.user?.id;
  if (!userId) return res.status(200).json({ show: false });
  const membership = await db.sellerMember.findFirst({ where: { userId }, select: { id: true } });
  return res.status(200).json({ show: membership !== null });
}
