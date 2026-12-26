// Who is on one side of a sale: the buyer, the shop's owner, or anyone on its team. An admin can be one
// of them too, and then another admin has to act. This is the only place that decides it.
// Ask inside the transaction that makes the change, so joining a team a moment ago counts.
import type { Prisma } from "@prisma/client";
import { marketAudit } from "./audit";
import type { AuditBy } from "./audit-row";
import { MarketRuleError } from "./errors";

type Tx = Prisma.TransactionClient;

const onTeam = (userId: string) => ({ OR: [{ ownerUserId: userId }, { members: { some: { userId } } }] });

/** Which of these sellers the user owns or works for. */
export async function sellersOfParty(client: Pick<Tx, "seller">, userId: string, sellerIds: readonly string[]): Promise<Set<string>> {
  const rows = await client.seller.findMany({ where: { id: { in: [...sellerIds] }, ...onTeam(userId) }, select: { id: true } });
  return new Set(rows.map((r) => r.id));
}

/** True when the user owns the seller or is on its team. Throws for an unknown seller, so a bad id never passes as "not theirs". */
export async function isPartyToSeller(client: Pick<Tx, "seller">, userId: string, sellerId: string): Promise<boolean> {
  const seller = await client.seller.findUnique({ where: { id: sellerId }, select: { ownerUserId: true, members: { where: { userId }, select: { id: true } } } });
  if (!seller) throw new MarketRuleError("seller_not_found", "That seller doesn't exist.", 404);
  return seller.ownerUserId === userId || seller.members.length > 0;
}

/** The orders this person bought, or sold any part of. */
export const ordersOfParty = (userId: string): Prisma.MarketOrderWhereInput => ({ OR: [{ buyerId: userId }, { subOrders: { some: { seller: onTeam(userId) } } }] });

export async function isPartyToOrder(client: Pick<Tx, "marketOrder">, userId: string, orderId: string): Promise<boolean> {
  return (await client.marketOrder.findFirst({ where: { id: orderId, ...ordersOfParty(userId) }, select: { id: true } })) !== null;
}

/** The same rule for a row that already has its buyer and its team loaded. */
export interface Parties {
  buyerId: string;
  seller: { ownerUserId: string; members: { userId: string }[] };
}
export const isParty = (p: Parties, userId: string): boolean => p.buyerId === userId || p.seller.ownerUserId === userId || p.seller.members.some((m) => m.userId === userId);

// ---- Refusing it ----

/** Knows what to write in the audit log. auditRefusals() writes it, because the transaction this is thrown in leaves nothing behind. */
export class OwnPartyError extends MarketRuleError {
  constructor(code: string, message: string, readonly what: string, readonly resource: string, readonly resourceId: string) {
    super(code, message, 403);
  }
}

const userOf = (by: AuditBy): string => by.actor.id ?? "";

/** `what` is a short code for the audit log, such as "refund". */
export async function refuseOwnOrder(client: Pick<Tx, "marketOrder">, by: AuditBy, orderId: string, what: string): Promise<void> {
  if (await isPartyToOrder(client, userOf(by), orderId)) throw new OwnPartyError("own_order", "You bought this or work for a shop that sold it, so another admin has to do this.", what, "MarketOrder", orderId);
}

export async function refuseOwnShop(client: Pick<Tx, "seller">, by: AuditBy, sellerId: string, what: string): Promise<void> {
  if (await isPartyToSeller(client, userOf(by), sellerId)) throw new OwnPartyError("own_shop", "You own this shop or work for it, so another admin has to do this.", what, "Seller", sellerId);
}

/** Runs an admin action. When it was refused because it's their own, that's kept, by id only. */
export async function auditRefusals<T>(by: AuditBy, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (err instanceof OwnPartyError) await marketAudit("market.own_party.refused", { ...by, resource: err.resource, resourceId: err.resourceId, metadata: { what: err.what } });
    throw err;
  }
}
