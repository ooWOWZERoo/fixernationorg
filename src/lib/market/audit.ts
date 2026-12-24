import { logAction } from "@/lib/audit";
import { marketAuditRow, type MarketAuditOptions } from "./audit-row";

export type { MarketActor, MarketAuditOptions } from "./audit-row";

/** Writes an audit entry for a marketplace action. Metadata is scrubbed of personal details and secrets first. */
export async function marketAudit(action: string, opts: MarketAuditOptions): Promise<void> {
  await logAction(marketAuditRow(action, opts));
}
