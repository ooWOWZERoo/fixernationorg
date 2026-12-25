// Stock changes. The check and the write happen in one SQL statement, so a
// reservation that lands between a read and a write can never be undercut.
// Imports types only.

export interface RawClient {
  $executeRaw(query: TemplateStringsArray, ...values: unknown[]): Promise<number>;
}

/**
 * Sets a variant's stock. A number only applies while `reservedQty <= qty`;
 * null (unlimited) always applies. The listing and seller are in the WHERE
 * clause too, so an id from another seller's listing matches nothing.
 * Returns false when no row changed: not found, or stock would drop below
 * what is already reserved.
 */
export async function setVariantStock(
  client: RawClient,
  where: { sellerId: string; listingId: string; variantId: string },
  qty: number | null,
): Promise<boolean> {
  if (qty !== null && (!Number.isSafeInteger(qty) || qty < 0)) throw new RangeError("Stock must be a whole number, zero or more.");
  const changed =
    qty === null
      ? await client.$executeRaw`UPDATE "MarketListingVariant" v SET "stockQty" = NULL, "updatedAt" = NOW()
          FROM "MarketListing" l
          WHERE v."id" = ${where.variantId} AND v."listingId" = ${where.listingId}
            AND l."id" = v."listingId" AND l."sellerId" = ${where.sellerId}`
      : await client.$executeRaw`UPDATE "MarketListingVariant" v SET "stockQty" = ${qty}, "updatedAt" = NOW()
          FROM "MarketListing" l
          WHERE v."id" = ${where.variantId} AND v."listingId" = ${where.listingId}
            AND l."id" = v."listingId" AND l."sellerId" = ${where.sellerId}
            AND v."reservedQty" <= ${qty}`;
  return changed === 1;
}
