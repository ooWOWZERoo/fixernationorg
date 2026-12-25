// Shared start for the routes that act on a booking (/api/market/bookings/[id]/* and /api/market/seller/bookings/[id]/*).
// None of them looks at the marketplace switches, and a booking that isn't yours, or isn't paid for, is a 404.
import type { NextApiRequest, NextApiResponse } from "next";
import type { SellerMemberRole } from "@prisma/client";
import { getServerSession } from "next-auth";
import { getClientIp } from "@/lib/audit";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { checkRateLimit } from "@/lib/rate-limit";
import type { AuditBy } from "./audit-row";
import { requireSubOrderSeller } from "./participant";
import { allowSellerWrite, idParam } from "./seller-api";

const TOO_MANY = "That's a lot of tries. Wait a minute and try again.";

export async function bookingUser(req: NextApiRequest, res: NextApiResponse, methods: string[]): Promise<{ id: string; email: string | null; by: AuditBy } | null> {
  res.setHeader("Cache-Control", "private, no-store");
  if (!methods.includes(req.method ?? "")) {
    res.setHeader("Allow", methods.join(", "));
    res.status(405).json({ error: "Method not allowed" });
    return null;
  }
  const session = await getServerSession(req, res, authOptions);
  if (!session?.user?.id) {
    res.status(401).json({ error: "Please sign in." });
    return null;
  }
  const { id, email = null } = session.user;
  return { id, email, by: { actor: { id, email }, ip: getClientIp(req) } };
}

export async function allowBooking(res: NextApiResponse, key: string, max: number): Promise<boolean> {
  const rl = await checkRateLimit(key, max, 60_000);
  if (rl.allowed) return true;
  res.status(429).json({ error: TOO_MANY });
  return false;
}

export interface BuyerBookingCall {
  bookingId: string;
  buyer: { id: string; email: string | null };
  by: AuditBy;
}

/** POST, by the person who booked. */
export async function buyerBookingRequest(req: NextApiRequest, res: NextApiResponse): Promise<BuyerBookingCall | null> {
  const who = await bookingUser(req, res, ["POST"]);
  if (!who) return null;
  const id = idParam(req);
  const b = id && (await db.booking.findFirst({ where: { id, buyerId: who.id, orderLine: { subOrder: { order: { paidAt: { not: null } } } } }, select: { id: true } }));
  if (!b) {
    res.status(404).json({ error: "Not found" });
    return null;
  }
  if (!(await allowBooking(res, "mkt-booking:" + who.id, 20))) return null;
  return { bookingId: b.id, buyer: { id: who.id, email: who.email }, by: who.by };
}

export interface SellerBookingCall {
  bookingId: string;
  sellerId: string;
  by: AuditBy;
}

/** POST, by the seller's team. A suspended seller too: what's booked still has to be finished. */
export async function sellerBookingRequest(req: NextApiRequest, res: NextApiResponse, minRole: SellerMemberRole = "STAFF"): Promise<SellerBookingCall | null> {
  res.setHeader("Cache-Control", "private, no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    res.status(405).json({ error: "Method not allowed" });
    return null;
  }
  const id = idParam(req);
  const b = id && (await db.booking.findUnique({ where: { id }, select: { id: true, orderLine: { select: { subOrderId: true } } } }));
  const seller = await requireSubOrderSeller(req, res, b ? b.orderLine.subOrderId : null, { minRole, statuses: ["ACTIVE", "SUSPENDED"] });
  if (!seller || !b) return null;
  if (!(await allowSellerWrite(res, seller.userId))) return null;
  return { bookingId: b.id, sellerId: seller.seller.id, by: { actor: { id: seller.userId, email: seller.email }, ip: getClientIp(req) } };
}
