// Who may see an existing order. Neither check looks at the marketplace switches:
// people keep access to what they already bought or sold after it's turned off.
import type { NextApiRequest, NextApiResponse } from "next";
import { getServerSession } from "next-auth";
import type { Seller, SellerMemberRole, SellerStatus } from "@prisma/client";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { hasSellerRole } from "./seller-rules";

async function signedIn(req: NextApiRequest, res: NextApiResponse): Promise<{ userId: string; email: string | null } | null> {
  const session = await getServerSession(req, res, authOptions);
  if (session?.user?.id) return { userId: session.user.id, email: session.user.email ?? null };
  res.status(401).json({ error: "Please sign in." });
  return null;
}

export interface OrderBuyer {
  userId: string;
  email: string | null;
  orderId: string;
}

/** Only the person who placed the order. Everyone else gets a 404, so an id says nothing about whether it exists. */
export async function requireOrderBuyer(req: NextApiRequest, res: NextApiResponse, orderId: string | null): Promise<OrderBuyer | null> {
  const who = await signedIn(req, res);
  if (!who) return null;
  const order = orderId && (await db.marketOrder.findFirst({ where: { id: orderId, buyerId: who.userId }, select: { id: true } }));
  if (!order) {
    res.status(404).json({ error: "Not found" });
    return null;
  }
  return { ...who, orderId: order.id };
}

export interface SubOrderSeller {
  userId: string;
  email: string | null;
  role: SellerMemberRole;
  seller: Seller;
  subOrderId: string;
}

/**
 * Someone on the team that sold this part of the order. Only orders that really
 * sold count: an unpaid or late-paid one is a 404, and so is another seller's part.
 */
export async function requireSubOrderSeller(
  req: NextApiRequest,
  res: NextApiResponse,
  subOrderId: string | null,
  opts: { minRole?: SellerMemberRole; statuses?: SellerStatus[] } = {},
): Promise<SubOrderSeller | null> {
  const who = await signedIn(req, res);
  if (!who) return null;
  const sub = subOrderId
    ? await db.marketSubOrder.findFirst({
        where: { id: subOrderId, order: { paidAt: { not: null } }, seller: { members: { some: { userId: who.userId } } } },
        select: { id: true, seller: { include: { members: { where: { userId: who.userId }, select: { role: true } } } } },
      })
    : null;
  if (!sub) {
    res.status(404).json({ error: "Not found" });
    return null;
  }
  const { members, ...seller } = sub.seller;
  const { role } = members[0];
  if (!hasSellerRole(role, opts.minRole ?? "STAFF")) {
    res.status(403).json({ error: "Your role on this seller account doesn't allow that." });
    return null;
  }
  if (!(opts.statuses ?? ["ACTIVE"]).includes(seller.status)) {
    res.status(403).json({ error: "This seller account isn't active." });
    return null;
  }
  return { ...who, role, seller, subOrderId: sub.id };
}
