import type { Prisma, Seller, SellerMember } from "@prisma/client";
import { db } from "@/lib/db";
import { marketAuditTx, type AuditBy } from "./audit-row";
import { firstFreeSlug, slugFromTitle, slugSearchPrefix } from "./slug";

export type NewSeller = Pick<Prisma.SellerUncheckedCreateInput, "displayName" | "slug" | "ownerUserId" | "createdByAdminId" | "tier" | "isTest" | "bio" | "logoUrl" | "timezone">;

/** Creates a DRAFT seller, its owner's team row and the audit entry in the caller's transaction, so none can exist without the others. */
export async function createSellerTx(tx: Prisma.TransactionClient, data: NewSeller, by: AuditBy, extra: Record<string, unknown> = {}): Promise<Seller & { members: SellerMember[] }> {
  const seller = await tx.seller.create({
    data: { ...data, members: { create: { userId: data.ownerUserId, role: "OWNER" } } },
    include: { members: true },
  });
  await marketAuditTx(tx, "market.seller.created", {
    ...by, resource: "Seller", resourceId: seller.id,
    metadata: { ownerUserId: seller.ownerUserId, slug: seller.slug, tier: seller.tier, status: seller.status, isTest: seller.isTest, ...extra },
  });
  return seller;
}

/** A shop address nobody uses right now. Two saves at once can pick the same one, so callers retry when the unique constraint refuses it. */
export async function freeSellerSlug(displayName: string, client: Pick<Prisma.TransactionClient, "seller"> = db): Promise<string> {
  const base = slugFromTitle(displayName, "shop");
  const rows = await client.seller.findMany({ where: { slug: { startsWith: slugSearchPrefix(base) } }, select: { slug: true } });
  return firstFreeSlug(base, new Set(rows.map((r) => r.slug)));
}
