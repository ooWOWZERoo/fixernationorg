// Stripe webhook replay protection. Claim an event before working on it, then
// mark it done or failed. This is one of three layers: the work itself must
// also flip its own status once and use Stripe idempotency keys.
import { db } from "@/lib/db";
import { claimEventWith, eventStore, type EventClaim } from "./event-log-core";
import { scrubMetadata } from "./scrub";

export type { EventClaim } from "./event-log-core";

const store = eventStore(db);

export function claimEvent(id: string, type: string): Promise<EventClaim> {
  return claimEventWith(store, id, type, new Date());
}

/**
 * Pass the claimedAt that claimEvent() returned. Returns false and changes
 * nothing when a newer attempt has taken over, so that attempt decides the result.
 */
export function completeEvent(id: string, claimedAt: Date): Promise<boolean> {
  return store.finish(id, claimedAt, { status: "DONE", processedAt: new Date() });
}

/** As completeEvent(). Never fails a newer attempt or an event that already finished. */
export function failEvent(id: string, claimedAt: Date, err: unknown): Promise<boolean> {
  const { message } = scrubMetadata({ message: err instanceof Error ? err.message : "Unknown error" });
  return store.finish(id, claimedAt, { status: "FAILED", error: String(message) });
}
