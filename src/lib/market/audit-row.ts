// Builds a marketplace audit row. Pure apart from the scrubber.
import type { Prisma } from "@prisma/client";
import { scrubMetadata } from "./scrub";

export interface MarketActor {
  id?: string | null;
  email?: string | null;
}

/** Who made a change and from where, for functions that write their own audit row. */
export interface AuditBy {
  actor: MarketActor;
  ip: string | null;
}

export interface MarketAuditOptions {
  /** The signed-in user, or "system" for work no user started. */
  actor: MarketActor | "system";
  resource: string;
  resourceId?: string | null;
  metadata?: Record<string, unknown>;
  ip?: string | null;
}

export function marketAuditRow(action: string, opts: MarketAuditOptions) {
  if (!action.startsWith("market.")) throw new Error("Market audit actions must start with market.");
  const actor = opts.actor === "system" ? { id: null, email: "system:market" } : opts.actor;
  return {
    actorId: actor.id ?? null,
    actorEmail: actor.email ?? null,
    action,
    resource: opts.resource,
    resourceId: opts.resourceId ?? null,
    metadata: opts.metadata ? scrubMetadata(opts.metadata) : null,
    ip: opts.ip ?? null,
  };
}

/**
 * Writes the entry in the caller's transaction, so the record and the change
 * it describes commit or fail together. Unlike marketAudit(), a failure throws.
 */
export async function marketAuditTx(tx: Pick<Prisma.TransactionClient, "auditLog">, action: string, opts: MarketAuditOptions): Promise<void> {
  const row = marketAuditRow(action, opts);
  await tx.auditLog.create({ data: { ...row, metadata: (row.metadata ?? undefined) as Prisma.InputJsonValue | undefined } });
}
