// Reads the launch gate sign-offs. Kept apart from launch-gate.ts so the switches route needs nothing else.
import type { MarketGateSignoff, Prisma } from "@prisma/client";
import { unsignedItems, type GateItem } from "./gate-core";

/** Signing, withdrawing and turning on a gated switch take turns, so none of them works from an old answer. */
export async function lockGate(tx: Pick<Prisma.TransactionClient, "$queryRaw">): Promise<void> {
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext('market-launch-gate'))`;
}

export const loadSignoffs = (client: Pick<Prisma.TransactionClient, "marketGateSignoff">, environment: string): Promise<MarketGateSignoff[]> =>
  client.marketGateSignoff.findMany({ where: { environment }, orderBy: { seq: "desc" } });

/** The items still missing on this site. Read fresh, never cached. */
export async function loadUnsignedItems(client: Pick<Prisma.TransactionClient, "marketGateSignoff">, environment: string): Promise<GateItem[]> {
  return unsignedItems(await loadSignoffs(client, environment), environment);
}
