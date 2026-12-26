import type { NextApiRequest, NextApiResponse } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { hasBuyerBookings } from "@/lib/market/booking-views";
import { isMarketEnabled } from "@/lib/market/flags";
import { hasBuyerOrders } from "@/lib/market/order-views";

// GET: which Fixer Market links should the account menu show? Always answers 200,
// because every account page asks. Past orders keep their link with the marketplace off.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "private, no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const session = await getServerSession(req, res, authOptions);
  const userId = session?.user?.id;
  if (!userId) return res.status(200).json({ show: false, orders: false, cases: false, bookings: false });
  const on = await isMarketEnabled();
  const [membership, orders, bookings] = await Promise.all([
    on ? db.sellerMember.findFirst({ where: { userId }, select: { id: true } }) : null,
    hasBuyerOrders(userId),
    hasBuyerBookings(userId),
  ]);
  return res.status(200).json({ show: membership !== null, orders, cases: on && orders, bookings });
}
