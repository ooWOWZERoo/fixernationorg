// A seller's shipping profiles. Every query is scoped by the seller's id.
import { Prisma, type ShippingProfile } from "@prisma/client";
import { db } from "@/lib/db";
import { marketAuditTx } from "./audit-row";
import { MarketRuleError } from "./errors";
import type { ShippingProfileInput } from "./shipping-input";
import type { Who } from "./seller-listings";

const notFound = () => new MarketRuleError("shipping_not_found", "That shipping profile doesn't exist.", 404);

export type ShippingRow = ShippingProfile & { _count: { listings: number } };

export function listShippingProfiles(sellerId: string): Promise<ShippingRow[]> {
  return db.shippingProfile.findMany({ where: { sellerId }, orderBy: [{ name: "asc" }, { id: "asc" }], take: 200, include: { _count: { select: { listings: true } } } });
}

export async function createShippingProfile({ ctx, ip }: Who, input: ShippingProfileInput): Promise<ShippingProfile> {
  return db.$transaction(async (tx) => {
    const created = await tx.shippingProfile.create({ data: { ...input, sellerId: ctx.seller.id } });
    await marketAuditTx(tx, "market.shipping.created", {
      actor: { id: ctx.userId, email: ctx.email }, resource: "ShippingProfile", resourceId: created.id, ip, metadata: { sellerId: ctx.seller.id, isTest: ctx.seller.isTest },
    });
    return created;
  });
}

export async function updateShippingProfile({ ctx, ip }: Who, id: string, input: ShippingProfileInput): Promise<ShippingProfile> {
  return db.$transaction(async (tx) => {
    const done = await tx.shippingProfile.updateMany({ where: { id, sellerId: ctx.seller.id }, data: input });
    if (done.count !== 1) throw notFound();
    await marketAuditTx(tx, "market.shipping.updated", {
      actor: { id: ctx.userId, email: ctx.email }, resource: "ShippingProfile", resourceId: id, ip, metadata: { sellerId: ctx.seller.id, isTest: ctx.seller.isTest },
    });
    return tx.shippingProfile.findFirstOrThrow({ where: { id, sellerId: ctx.seller.id } });
  });
}

export async function deleteShippingProfile({ ctx, ip }: Who, id: string): Promise<void> {
  try {
    await db.$transaction(async (tx) => {
      const used = await tx.marketListing.count({ where: { shippingProfileId: id, sellerId: ctx.seller.id } });
      if (used > 0) throw new MarketRuleError("shipping_in_use", "Listings still use this profile (" + used + "). Move them to another profile first.", 409);
      const done = await tx.shippingProfile.deleteMany({ where: { id, sellerId: ctx.seller.id } });
      if (done.count !== 1) throw notFound();
      await marketAuditTx(tx, "market.shipping.deleted", {
        actor: { id: ctx.userId, email: ctx.email }, resource: "ShippingProfile", resourceId: id, ip, metadata: { sellerId: ctx.seller.id, isTest: ctx.seller.isTest },
      });
    });
  } catch (err) {
    // A listing picked this profile just now: the database refuses the delete.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2003") {
      throw new MarketRuleError("shipping_in_use", "A listing is using this profile. Move it to another profile first.", 409);
    }
    throw err;
  }
}
