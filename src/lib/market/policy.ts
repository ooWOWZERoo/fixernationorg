import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { marketAuditTx, type AuditBy } from "./audit-row";
import { MarketRuleError } from "./errors";
import {
  POLICY_KEYS,
  missingPolicyMessage,
  parsePolicy,
  policyKey,
  policyStates,
  readPolicy,
  resolvePolicies,
  type PolicyKey,
  type PolicySnapshot,
  type PolicyState,
  type PolicyValue,
} from "./policy-core";

export { POLICY_KEYS, type PolicyKey, type PolicySnapshot, type PolicyState, type PolicyValue };

type Reader = Pick<Prisma.TransactionClient, "setting">;

const readRows = (keys: readonly PolicyKey[], client: Reader) =>
  client.setting.findMany({ where: { key: { in: keys.map(policyKey) } }, select: { key: true, value: true } });

/** Every policy and whether it's set, for the admin page. */
export async function loadPolicyStates(client: Reader = db): Promise<PolicyState[]> {
  return policyStates(await readRows(POLICY_KEYS, client));
}

/** One value, read fresh. An unset or unusable value is { configured: false }, never the recommended value. */
export async function getPolicy(key: PolicyKey, client: Reader = db): Promise<{ configured: false } | { configured: true; value: PolicyValue }> {
  const read = readPolicy(await readRows([key], client), key);
  return read.configured ? { configured: true, value: read.value } : { configured: false };
}

/** A number of days or basis points. Null while it isn't set, which switches off whatever needs it. */
export async function getPolicyNumber(key: PolicyKey, client: Reader = db): Promise<number | null> {
  const p = await getPolicy(key, client);
  return p.configured && typeof p.value === "number" ? p.value : null;
}

/**
 * The values in force right now for the keys a case, dispute or review window
 * needs, to copy onto its own record (G14). Pass the caller's transaction so the
 * snapshot is read in the same one that creates the record. Throws a
 * MarketRuleError that names every key that isn't set.
 */
export async function getPolicySnapshot<K extends PolicyKey>(keys: readonly K[], tx: Reader = db): Promise<PolicySnapshot<K>> {
  const resolved = resolvePolicies(await readRows(keys, tx), keys);
  if (!resolved.ok) throw new MarketRuleError("policy_not_configured", missingPolicyMessage(resolved.missing), 503);
  return resolved.values;
}

export interface PolicyActor {
  id: string | null;
  email: string | null;
  adminRole: string | null | undefined;
}

type WriteClient = {
  $transaction: <T>(fn: (tx: Pick<Prisma.TransactionClient, "setting" | "auditLog">) => Promise<T>) => Promise<T>;
};

/**
 * Sets one value, or clears it with null so the feature switches off again.
 * Super Admin only, and the audit row commits with the change or neither does.
 * Returns whether anything changed.
 */
export async function changePolicy(
  key: PolicyKey,
  value: string | null,
  by: AuditBy & { actor: PolicyActor },
  client: WriteClient = db as unknown as WriteClient,
): Promise<boolean> {
  if (by.actor.adminRole !== "SUPER_ADMIN") throw new MarketRuleError("policy_super_admin_only", "Only a Super Admin can change a policy.", 403);
  let stored: string | null = null;
  if (value !== null) {
    const parsed = parsePolicy(key, value);
    if (!parsed.ok) throw new MarketRuleError("policy_invalid", parsed.problem, 400);
    stored = parsed.stored;
  }
  const row = policyKey(key);
  return client.$transaction(async (tx) => {
    const previous = (await tx.setting.findUnique({ where: { key: row } }))?.value ?? null;
    if (previous === stored) return false;
    if (stored === null) await tx.setting.delete({ where: { key: row } });
    else await tx.setting.upsert({ where: { key: row }, create: { key: row, value: stored }, update: { value: stored } });
    await marketAuditTx(tx, "market.policy.changed", {
      actor: { id: by.actor.id, email: by.actor.email },
      ip: by.ip,
      resource: "MarketPolicy",
      resourceId: row,
      metadata: { key: row, from: previous, to: stored },
    });
    return true;
  });
}
