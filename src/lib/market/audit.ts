import { logAction } from "@/lib/audit";
import { scrubMetadata } from "./scrub";

export interface MarketActor {
  id?: string | null;
  email?: string | null;
}

export interface MarketAuditOptions {
  /** The signed-in user, or "system" for work no user started. */
  actor: MarketActor | "system";
  resource: string;
  resourceId?: string | null;
  metadata?: Record<string, unknown>;
  ip?: string | null;
}

/** Writes an audit entry for a marketplace action. Metadata is scrubbed of personal details and secrets first. */
export async function marketAudit(action: string, opts: MarketAuditOptions): Promise<void> {
  if (!action.startsWith("market.")) throw new Error("Market audit actions must start with market.");
  const system = opts.actor === "system";
  await logAction({
    actorId: system ? null : (opts.actor as MarketActor).id ?? null,
    actorEmail: system ? "system:market" : (opts.actor as MarketActor).email ?? null,
    action,
    resource: opts.resource,
    resourceId: opts.resourceId ?? null,
    metadata: opts.metadata ? scrubMetadata(opts.metadata) : null,
    ip: opts.ip ?? null,
  });
}
