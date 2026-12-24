// Which Stripe events still need work. Pure: no imports.

export const STALE_AFTER_MS = 5 * 60 * 1000;

/**
 * new          first time this event is seen: process it
 * retry        an earlier attempt failed or died: process it
 * already_done finished before: answer 200 and do nothing
 * in_progress  another request is on it right now: do nothing, and answer with
 *              an error so Stripe tries again later in case that request dies
 */
export type EventClaim = "new" | "retry" | "already_done" | "in_progress";

export interface EventRow {
  status: "PROCESSING" | "DONE" | "FAILED";
  claimedAt: Date;
}

export interface EventStore {
  /** Inserts as PROCESSING. False when the id already exists. */
  insert(id: string, type: string, now: Date): Promise<boolean>;
  read(id: string): Promise<EventRow | null>;
  /** Starts a new attempt, only if the row still looks like `seen`. */
  reclaim(id: string, seen: EventRow, now: Date): Promise<boolean>;
}

export function claimDecision(row: EventRow, now: Date): Exclude<EventClaim, "new"> {
  if (row.status === "DONE") return "already_done";
  if (row.status === "FAILED") return "retry";
  return now.getTime() - row.claimedAt.getTime() > STALE_AFTER_MS ? "retry" : "in_progress";
}

export async function claimEventWith(store: EventStore, id: string, type: string, now: Date): Promise<EventClaim> {
  if (await store.insert(id, type, now)) return "new";
  const row = await store.read(id);
  if (!row) throw new Error("Stripe event log row disappeared");
  const decision = claimDecision(row, now);
  if (decision !== "retry") return decision;
  // Two retries can arrive together. Only one gets to change the row.
  return (await store.reclaim(id, row, now)) ? "retry" : "in_progress";
}
