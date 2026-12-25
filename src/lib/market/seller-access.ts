import type { NextApiRequest, NextApiResponse } from "next";
import { getServerSession } from "next-auth";
import type { Seller, SellerMemberRole, SellerStatus } from "@prisma/client";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { MarketRuleError } from "./errors";
import { hasSellerRole } from "./seller-rules";

export interface SellerContext {
  userId: string;
  email: string | null;
  role: SellerMemberRole;
  seller: Seller;
}

/**
 * Looks up the caller's seller from SellerMember on every request, never from
 * the user's membership role or a cached claim. Sends the error response itself
 * and returns null when refused. Callers must scope every query by
 * `ctx.seller.id`. Check requireMarketApi() first.
 *
 * Only ACTIVE sellers pass unless `statuses` says otherwise. Someone on more
 * than one team must name the seller with ?sellerId=.
 */
export async function requireSellerMember(
  req: NextApiRequest,
  res: NextApiResponse,
  minRole: SellerMemberRole = "STAFF",
  opts: { statuses?: SellerStatus[] } = {},
): Promise<SellerContext | null> {
  const session = await getServerSession(req, res, authOptions);
  const userId = session?.user?.id;
  if (!userId) {
    res.status(401).json({ error: "Please sign in." });
    return null;
  }
  const sellerId = req.query.sellerId;
  if (Array.isArray(sellerId)) {
    res.status(400).json({ error: "Choose one seller account." });
    return null;
  }
  const memberships = await db.sellerMember.findMany({
    where: { userId, ...(sellerId ? { sellerId } : {}) },
    include: { seller: true },
    take: 2,
  });
  if (memberships.length === 0) {
    res.status(404).json({ error: "Not found" });
    return null;
  }
  if (memberships.length > 1) {
    res.status(400).json({ error: "Choose which seller account to use." });
    return null;
  }
  const { role, seller } = memberships[0];
  if (!hasSellerRole(role, minRole)) {
    res.status(403).json({ error: "Your role on this seller account doesn't allow that." });
    return null;
  }
  if (!(opts.statuses ?? ["ACTIVE"]).includes(seller.status)) {
    res.status(403).json({ error: "This seller account isn't active." });
    return null;
  }
  return { userId, email: session.user.email ?? null, role, seller };
}

/** Which of these sellers the user owns or works for. */
export async function ownSellerIds(userId: string, sellerIds: readonly string[]): Promise<Set<string>> {
  const rows = await db.seller.findMany({ where: { id: { in: [...sellerIds] }, OR: [{ ownerUserId: userId }, { members: { some: { userId } } }] }, select: { id: true } });
  return new Set(rows.map((r) => r.id));
}

/** True when the user owns the seller or is on its team. Throws for an unknown seller, so a bad id can't pass the self-commission guard. */
export async function isSellerSelf(userId: string, sellerId: string): Promise<boolean> {
  const seller = await db.seller.findUnique({
    where: { id: sellerId },
    select: { ownerUserId: true, members: { where: { userId }, select: { id: true } } },
  });
  if (!seller) throw new MarketRuleError("seller_not_found", "That seller doesn't exist.", 404);
  return seller.ownerUserId === userId || seller.members.length > 0;
}
