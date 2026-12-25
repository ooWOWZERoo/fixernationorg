// Binds the simulated gateway to the Setting table (no schema change in M0a)
// and to the market audit log. Only reachable through getGateway().
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { marketAudit } from "../audit";
import { createSimulatedGateway, SIM_KEY_PREFIX, type SimStore } from "./simulated-core";

/** Pass a transaction to keep a change to the simulated Stripe together with its audit entry. */
export const settingStore = (client: Pick<Prisma.TransactionClient, "setting">): SimStore => ({
  async get(key) {
    const row = await client.setting.findUnique({ where: { key } });
    return row?.value ?? null;
  },
  async set(key, value) {
    await client.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
  },
  async list(prefix) {
    const rows = await client.setting.findMany({ where: { key: { startsWith: prefix } }, orderBy: { key: "asc" } });
    return rows.map((r) => r.value);
  },
});

export function createDbSimulatedGateway() {
  return createSimulatedGateway(settingStore(db), (action, metadata) =>
    marketAudit(action, { actor: "system", resource: "MarketSimulated", metadata }),
  );
}

export { SIM_KEY_PREFIX };
