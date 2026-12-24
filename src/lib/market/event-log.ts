// Stripe webhook replay protection. Claim an event before working on it, then
// mark it done or failed. This is one of three layers: the work itself must
// also flip its own status once and use Stripe idempotency keys.
import { db } from "@/lib/db";
import { claimEventWith, type EventClaim, type EventStore } from "./event-log-core";
import { scrubMetadata } from "./scrub";

export type { EventClaim } from "./event-log-core";

const store: EventStore = {
  async insert(id, type, now) {
    const { count } = await db.stripeEventLog.createMany({ data: [{ id, type, receivedAt: now, claimedAt: now }], skipDuplicates: true });
    return count === 1;
  },
  read: (id) => db.stripeEventLog.findUnique({ where: { id }, select: { status: true, claimedAt: true } }),
  async reclaim(id, seen, now) {
    const { count } = await db.stripeEventLog.updateMany({
      where: { id, status: seen.status, claimedAt: seen.claimedAt },
      data: { status: "PROCESSING", claimedAt: now, error: null },
    });
    return count === 1;
  },
};

export function claimEvent(id: string, type: string): Promise<EventClaim> {
  return claimEventWith(store, id, type, new Date());
}

export async function completeEvent(id: string): Promise<void> {
  await db.stripeEventLog.updateMany({ where: { id, status: { not: "DONE" } }, data: { status: "DONE", processedAt: new Date(), error: null } });
}

/** Never turns a finished event back into a failed one. */
export async function failEvent(id: string, err: unknown): Promise<void> {
  const { message } = scrubMetadata({ message: err instanceof Error ? err.message : "Unknown error" });
  await db.stripeEventLog.updateMany({ where: { id, status: "PROCESSING" }, data: { status: "FAILED", error: String(message) } });
}
