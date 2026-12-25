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

export interface StockLine {
  variantId: string;
  quantity: number;
}

/**
 * Locks a listing's options in id order, the order checkout uses. Take this
 * before changing more than one, or a save and a checkout can lock each other out.
 */
export function lockListingVariants(client: { $queryRaw(query: TemplateStringsArray, ...values: unknown[]): Promise<unknown> }, listingId: string): Promise<unknown> {
  return client.$queryRaw`SELECT "id" FROM "MarketListingVariant" WHERE "listingId" = ${listingId} ORDER BY "id" COLLATE "C" FOR UPDATE`;
}

/**
 * Runs one statement per option, always in option id order, so two orders with
 * the same items can't lock each other out. Stops at the first option it can't
 * change and returns its id, or null when all went through. On an id, the caller
 * must roll back.
 */
async function eachVariant(lines: StockLine[], change: (line: StockLine) => Promise<number>): Promise<string | null> {
  const totals = new Map<string, number>();
  for (const { variantId, quantity } of lines) {
    if (!Number.isSafeInteger(quantity) || quantity < 1) throw new RangeError("Quantity must be a whole number above zero.");
    totals.set(variantId, (totals.get(variantId) ?? 0) + quantity);
  }
  const ordered = [...totals].sort(([a], [b]) => (a < b ? -1 : 1));
  for (const [variantId, quantity] of ordered) if ((await change({ variantId, quantity })) !== 1) return variantId;
  return null;
}

/** Holds stock for a checkout. Fails on the first option without enough free stock. */
export function reserveVariantStock(client: RawClient, lines: StockLine[]): Promise<string | null> {
  return eachVariant(lines, ({ variantId, quantity }) =>
    client.$executeRaw`UPDATE "MarketListingVariant" SET "reservedQty" = "reservedQty" + ${quantity}, "updatedAt" = NOW()
      WHERE "id" = ${variantId} AND ("stockQty" IS NULL OR "stockQty" - "reservedQty" >= ${quantity})`);
}

/** Gives a hold back. Fails rather than going below zero, which would mean it was already given back. */
export function releaseVariantStock(client: RawClient, lines: StockLine[]): Promise<string | null> {
  return eachVariant(lines, ({ variantId, quantity }) =>
    client.$executeRaw`UPDATE "MarketListingVariant" SET "reservedQty" = "reservedQty" - ${quantity}, "updatedAt" = NOW()
      WHERE "id" = ${variantId} AND "reservedQty" >= ${quantity}`);
}

/** Turns a hold into a sale once the order is paid. Unlimited stock stays unlimited, because NULL minus a number is NULL. */
export function consumeVariantStock(client: RawClient, lines: StockLine[]): Promise<string | null> {
  return eachVariant(lines, ({ variantId, quantity }) =>
    client.$executeRaw`UPDATE "MarketListingVariant" SET "stockQty" = "stockQty" - ${quantity}, "reservedQty" = "reservedQty" - ${quantity}, "updatedAt" = NOW()
      WHERE "id" = ${variantId} AND "reservedQty" >= ${quantity} AND ("stockQty" IS NULL OR "stockQty" >= ${quantity})`);
}

/** Puts sold stock back on sale when an order is canceled before it ships. Unlimited stock stays unlimited. */
export function restoreVariantStock(client: RawClient, lines: StockLine[]): Promise<string | null> {
  return eachVariant(lines, ({ variantId, quantity }) =>
    client.$executeRaw`UPDATE "MarketListingVariant" SET "stockQty" = "stockQty" + ${quantity}, "updatedAt" = NOW() WHERE "id" = ${variantId}`);
}
