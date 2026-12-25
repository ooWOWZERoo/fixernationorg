// Posting rules for the marketplace ledger. No database import: the caller
// passes a transaction, so this can be unit tested. ledger.ts adds the client.
//
// Sign convention: debits are positive, credits are negative, and a journal
// adds up to zero. Money owed to a seller is therefore a negative
// SELLER_PAYABLE amount. Entries on PLATFORM_CASH, PAYOUT_CLEARING and
// REFUND_CLEARING describe money moving in FNO's Stripe balance, so they always name
// the Stripe object. Per stripeRef they should add up to Stripe's net (see
// reconcile-core.ts). Money paid outside Stripe goes on EXTERNAL_PAYMENTS instead.
import type { LedgerAccount, LedgerEntryType, Prisma } from "@prisma/client";
import { marketAuditTx, type MarketAuditOptions } from "./audit-row";
import { MarketError, MarketRuleError } from "./errors";
import { assertCents } from "./money";
import { isSettlement } from "./reconcile-core";

export interface JournalEntryInput {
  account: LedgerAccount;
  /** Signed: debit positive, credit negative. Never zero. */
  amountCents: number;
  type: LedgerEntryType;
  sellerId?: string | null;
  affiliateId?: string | null;
  orderId?: string | null;
  subOrderId?: string | null;
  lineId?: string | null;
  stripeRef?: string | null;
  /** Shown to admins. No personal details. */
  memo?: string | null;
}

export interface JournalInput {
  /** Deterministic, for example order:<id>:paid. */
  journalId: string;
  /** Defaults to the journal id. Entry keys are this plus #0, #1 and so on. */
  idempotencyKey?: string;
  simulated: boolean;
  entries: JournalEntryInput[];
}

export interface StoredEntry extends Required<{ [K in keyof JournalEntryInput]: JournalEntryInput[K] extends infer T | undefined ? T : never }> {
  journalId: string;
  idempotencyKey: string;
  simulated: boolean;
}

export interface PostedJournal {
  journalId: string;
  entries: StoredEntry[];
  /** True when this journal was already in the ledger and nothing was written. */
  replayed: boolean;
}

/** The three things posting needs from a transaction. */
export interface LedgerStore {
  /** Holds other writers of the same journal until the transaction ends. */
  lock(journalId: string): Promise<void>;
  /** Entries that already use this journal id or first entry key. */
  find(journalId: string, firstKey: string): Promise<StoredEntry[]>;
  insert(entries: StoredEntry[]): Promise<void>;
  audit(metadata: { journalId: string; entryCount: number; debitCents: number; simulated: boolean }): Promise<void>;
}

const KEY = /^[A-Za-z][A-Za-z0-9_:.-]{2,199}$/;
const COMPARED = ["account", "amountCents", "type", "sellerId", "affiliateId", "orderId", "subOrderId", "lineId", "stripeRef", "simulated"] as const;

/** Throws unless the journal balances. Returns its total debit. */
export function assertBalanced(entries: Pick<JournalEntryInput, "amountCents">[]): number {
  if (entries.length < 2) throw new RangeError("a journal needs at least two entries");
  let sum = 0;
  let debit = 0;
  for (const e of entries) {
    assertCents(e.amountCents, "entry amount");
    if (e.amountCents === 0) throw new RangeError("an entry can't be zero");
    sum += e.amountCents;
    if (e.amountCents > 0) debit += e.amountCents;
  }
  if (!Number.isSafeInteger(debit)) throw new RangeError("journal total is too large");
  if (sum !== 0) throw new RangeError("journal does not balance: it is off by " + sum + " cents");
  return debit;
}

/** Without its Stripe id an entry could never be checked against Stripe. Simulated money has nothing to be checked against. */
export function assertStripeRefs(input: Pick<JournalInput, "journalId" | "simulated" | "entries">): void {
  if (input.simulated) return;
  const bad = input.entries.find((e) => isSettlement(e.account) && !e.stripeRef?.trim());
  if (bad) throw new MarketError("stripe_ref_missing", "Journal " + input.journalId + " has a " + bad.account + " entry without its Stripe id, so it wasn't posted.");
}

function toRows(input: JournalInput): StoredEntry[] {
  const key = input.idempotencyKey ?? input.journalId;
  for (const k of [input.journalId, key]) if (!KEY.test(k)) throw new RangeError("bad journal id or idempotency key");
  return input.entries.map((e, i) => ({
    journalId: input.journalId,
    idempotencyKey: key + "#" + i,
    account: e.account,
    amountCents: e.amountCents,
    type: e.type,
    sellerId: e.sellerId ?? null,
    affiliateId: e.affiliateId ?? null,
    orderId: e.orderId ?? null,
    subOrderId: e.subOrderId ?? null,
    lineId: e.lineId ?? null,
    stripeRef: e.stripeRef ?? null,
    memo: e.memo ?? null,
    simulated: input.simulated,
  }));
}

function sameJournal(wanted: StoredEntry[], stored: StoredEntry[]): boolean {
  const byKey = new Map(stored.map((e) => [e.idempotencyKey, e]));
  return (
    wanted.length === stored.length &&
    wanted.every((w) => {
      const s = byKey.get(w.idempotencyKey);
      return s !== undefined && s.journalId === w.journalId && COMPARED.every((f) => s[f] === w[f]);
    })
  );
}

/**
 * Posts one balanced journal, all or nothing, with one audit row. Posting the
 * same journal again writes nothing and returns the stored one. Reusing its id
 * for different entries throws, because that would hide a money mistake.
 */
export async function postJournalWith(store: LedgerStore, input: JournalInput): Promise<PostedJournal> {
  const debitCents = assertBalanced(input.entries);
  assertStripeRefs(input);
  const rows = toRows(input);
  await store.lock(input.journalId);
  const stored = await store.find(input.journalId, rows[0].idempotencyKey);
  if (stored.length > 0) {
    if (!sameJournal(rows, stored)) {
      throw new MarketRuleError("ledger_replay_mismatch", "Journal " + input.journalId + " is already in the ledger with different entries.");
    }
    return { journalId: input.journalId, entries: stored, replayed: true };
  }
  await store.insert(rows);
  await store.audit({ journalId: input.journalId, entryCount: rows.length, debitCents, simulated: input.simulated });
  return { journalId: input.journalId, entries: rows, replayed: false };
}

export type LedgerTx = Pick<Prisma.TransactionClient, "marketLedgerEntry" | "auditLog" | "$queryRaw">;

export async function lockJournal(tx: Pick<LedgerTx, "$queryRaw">, journalId: string): Promise<void> {
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${"market-ledger:" + journalId}))`;
}

/** Must be given a real transaction: the lock lasts until it ends. */
export function txLedgerStore(tx: LedgerTx, actor: MarketAuditOptions["actor"]): LedgerStore {
  return {
    lock: (journalId) => lockJournal(tx, journalId),
    find: (journalId, firstKey) =>
      tx.marketLedgerEntry.findMany({
        where: { OR: [{ journalId }, { idempotencyKey: firstKey }] },
        select: {
          journalId: true, idempotencyKey: true, account: true, amountCents: true, type: true, sellerId: true, affiliateId: true,
          orderId: true, subOrderId: true, lineId: true, stripeRef: true, simulated: true, memo: true,
        },
      }),
    insert: async (entries) => {
      await tx.marketLedgerEntry.createMany({ data: entries });
    },
    audit: (metadata) => marketAuditTx(tx, "market.ledger.posted", { actor, resource: "MarketLedgerEntry", resourceId: metadata.journalId, metadata }),
  };
}
