import { db } from "@/lib/db";
import { MarketRuleError } from "./errors";
import { getGateway, type StripeGateway } from "./gateway";
import { isSimId } from "./gateway/guards";
import { compareLedger, isSettlement, SETTLEMENT_ACCOUNTS, unbalancedJournals, type ReconcileReport } from "./reconcile-core";

export const MAX_RECONCILE_DAYS = 31;
const PAGE = 100;
const MAX_PAGES = 50;
const MAX_ENTRIES = 20_000;
const MAX_LOOKUPS = 200;

export interface LedgerReconciliation extends ReconcileReport {
  from: string;
  to: string;
  unbalanced: { journalId: string; offByCents: number }[];
  /** True when a limit was hit, so the report doesn't cover everything. */
  incomplete: boolean;
}

/** Reads every page up to the limit. */
async function readAll<T extends { id: string }>(read: (startingAfter?: string) => Promise<{ data: T[]; hasMore: boolean }>): Promise<{ data: T[]; complete: boolean }> {
  const data: T[] = [];
  for (let i = 0; i < MAX_PAGES; i++) {
    const page = await read(data[data.length - 1]?.id);
    data.push(...page.data);
    if (!page.hasMore || page.data.length === 0) return { data, complete: true };
  }
  return { data, complete: false };
}

const notFound = (err: unknown): boolean => (err as { code?: unknown } | null)?.code === "resource_missing";

/** `from` is included, `to` is not. Read-only: it never changes the ledger or Stripe. */
export async function reconcileLedger({ from, to }: { from: Date; to: Date }, gateway?: StripeGateway): Promise<LedgerReconciliation> {
  const span = to.getTime() - from.getTime();
  if (!(span > 0) || span > MAX_RECONCILE_DAYS * 86_400_000) {
    throw new MarketRuleError("reconcile_range", "Choose a range of up to " + MAX_RECONCILE_DAYS + " days.", 400);
  }
  const select = { journalId: true, account: true, amountCents: true, stripeRef: true, simulated: true } as const;
  const entries = await db.marketLedgerEntry.findMany({
    where: { createdAt: { gte: from, lt: to } },
    select,
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: MAX_ENTRIES + 1,
  });
  let incomplete = entries.length > MAX_ENTRIES;
  // A cut-off list could split the last journal, so don't judge balance on it.
  const unbalanced = incomplete ? [] : unbalancedJournals(entries);
  const base = { from: from.toISOString(), to: to.toISOString(), unbalanced };

  const gw = gateway ?? (await getGateway());
  if (gw.kind === "simulated") {
    if (entries.some((e) => !e.simulated)) {
      throw new MarketRuleError("reconcile_needs_stripe", "This range has real ledger entries, but Stripe mode is set to simulated. Switch it to test and run this again.");
    }
    return { ...base, ...compareLedger({ entries, transactions: [], transfers: [] }), incomplete };
  }

  const createdFrom = Math.floor(from.getTime() / 1000);
  const createdTo = Math.floor(to.getTime() / 1000);
  const [txns, transfers] = await Promise.all([
    readAll((startingAfter) => gw.listBalanceTransactions({ createdFrom, createdTo, limit: PAGE, startingAfter })),
    readAll((startingAfter) => gw.listTransfers({ createdFrom, createdTo, limit: PAGE, startingAfter })),
  ]);
  if (!txns.complete || !transfers.complete) incomplete = true;

  // The two sides record a payment at slightly different times, so one near
  // the edge can fall outside the range on one side. Fetch the missing halves.
  const inStripe = new Set(txns.data.map((t) => t.sourceId).filter((id): id is string => id !== null));
  const refs = new Set([...inStripe, ...transfers.data.map((t) => t.id)]);
  const wanted: string[] = [];
  for (const e of entries) {
    if (e.simulated || !e.stripeRef || !isSettlement(e.account) || refs.has(e.stripeRef)) continue;
    refs.add(e.stripeRef);
    if (!isSimId(e.stripeRef)) wanted.push(e.stripeRef);
  }
  if (wanted.length > MAX_LOOKUPS) incomplete = true;
  const transactions = [...txns.data];
  for (const sourceId of wanted.slice(0, MAX_LOOKUPS)) {
    try {
      transactions.push(...(await gw.listBalanceTransactions({ sourceId, limit: PAGE })).data);
    } catch (err) {
      if (!notFound(err)) throw err; // an outage is not a missing payment
    }
  }
  const outside = await db.marketLedgerEntry.findMany({
    where: {
      stripeRef: { in: [...refs] },
      simulated: false,
      account: { in: [...SETTLEMENT_ACCOUNTS] },
      OR: [{ createdAt: { lt: from } }, { createdAt: { gte: to } }],
    },
    select,
  });
  return { ...base, ...compareLedger({ entries: [...entries, ...outside], transactions, transfers: transfers.data }), incomplete };
}
