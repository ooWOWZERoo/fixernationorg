// Server-side start for the /account/seller/* pages: marketplace switch, sign-in
// and team membership. Anyone not on a team gets a plain 404.
import type { GetServerSidePropsContext, Redirect } from "next";
import { getServerSession } from "next-auth";
import type { Seller, SellerMemberRole } from "@prisma/client";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { marketGate } from "./gate";

export interface SellerChoice {
  id: string;
  displayName: string;
}

export type SellerPageResult =
  | { stop: { notFound: true } | { redirect: Redirect } }
  | { choose: SellerChoice[] }
  | { seller: Seller; role: SellerMemberRole; userId: string; email: string | null };

/** `existingRecords` skips only the marketplace switch, as in sellerRequest(). */
export async function loadSellerPage(ctx: GetServerSidePropsContext, opts: { existingRecords?: boolean } = {}): Promise<SellerPageResult> {
  ctx.res.setHeader("Cache-Control", "private, no-store");
  const gate = opts.existingRecords ? null : await marketGate(ctx);
  if (gate) return { stop: gate };
  const session = await getServerSession(ctx.req, ctx.res, authOptions);
  const userId = session?.user?.id;
  if (!userId) return { stop: { redirect: { destination: "/signin?callbackUrl=" + encodeURIComponent(ctx.resolvedUrl), permanent: false } } };
  const sellerId = ctx.query.sellerId;
  if (Array.isArray(sellerId)) return { stop: { notFound: true } };
  const teams = await db.sellerMember.findMany({
    where: { userId, ...(sellerId ? { sellerId } : {}) },
    include: { seller: true },
    orderBy: { createdAt: "asc" },
  });
  if (teams.length === 0) return { stop: { notFound: true } };
  if (teams.length > 1) return { choose: teams.map((t) => ({ id: t.seller.id, displayName: t.seller.displayName })) };
  return { seller: teams[0].seller, role: teams[0].role, userId, email: session.user.email ?? null };
}

/** For pages under the seller home: with several teams, go back there to pick one. */
export const CHOOSE_FIRST = { redirect: { destination: "/account/seller", permanent: false } } as const;
