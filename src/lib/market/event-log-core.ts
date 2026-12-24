// Which Stripe events still need work. No database import: the caller passes a
// client, so this can be unit tested. event-log.ts adds the real one.
import type { Prisma } from "@prisma/client";

export const STALE_AFTER_MS = 5 * 60 * 1000;

/**
 * new          first time this event is seen: process it
 * retry        an earlier attempt failed or died: process it
 * already_done finished before: answer 200 and do nothing
 * in_progress  another request is on it right now: do nothing, and answer with
 *              an error so Stripe tries again later in case that request dies
 */
export type EventClaimState = "new" | "retry" | "already_done" | "in_progress";

/** `claimedAt` identifies this attempt. Pass it to completeEvent() or failEvent(). Null when there is nothing to process. */
export type EventClaim =
  | { state: "new" | "retry"; claimedAt: Date }
  | { state: "already_done" | "in_progress"; claimedAt: null };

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
  /** Ends the attempt that claimed at `claimedAt`. False when that attempt is no longer the current one. */
  finish(id: string, claimedAt: Date, result: EventResult): Promise<boolean>;
}

export type EventResult = { status: "DONE"; processedAt: Date } | { status: "FAILED"; error: string };

export function eventStore(client: Pick<Prisma.TransactionClient, "stripeEventLog">): EventStore {
  return {
    async insert(id, type, now) {
      const { count } = await client.stripeEventLog.createMany({ data: [{ id, type, receivedAt: now, claimedAt: now }], skipDuplicates: true });
      return count === 1;
    },
    read: (id) => client.stripeEventLog.findUnique({ where: { id }, select: { status: true, claimedAt: true } }),
    async reclaim(id, seen, now) {
      const { count } = await client.stripeEventLog.updateMany({
        where: { id, status: seen.status, claimedAt: seen.claimedAt },
        data: { status: "PROCESSING", claimedAt: now, error: null },
      });
      return count === 1;
    },
    async finish(id, claimedAt, result) {
      const { count } = await client.stripeEventLog.updateMany({ where: { id, status: "PROCESSING", claimedAt }, data: { error: null, ...result } });
      return count === 1;
    },
  };
}

export function claimDecision(row: EventRow, now: Date): Exclude<EventClaimState, "new"> {
  if (row.status === "DONE") return "already_done";
  if (row.status === "FAILED") return "retry";
  return now.getTime() - row.claimedAt.getTime() > STALE_AFTER_MS ? "retry" : "in_progress";
}

export async function claimEventWith(store: EventStore, id: string, type: string, now: Date): Promise<EventClaim> {
  if (await store.insert(id, type, now)) return { state: "new", claimedAt: now };
  const row = await store.read(id);
  if (!row) throw new Error("Stripe event log row disappeared");
  const decision = claimDecision(row, now);
  if (decision !== "retry") return { state: decision, claimedAt: null };
  // Two retries can arrive together. Only one gets to change the row.
  return (await store.reclaim(id, row, now)) ? { state: "retry", claimedAt: now } : { state: "in_progress", claimedAt: null };
}
