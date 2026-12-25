// Compares the ledger with Stripe. Pure: no database or Stripe calls.
//
// Ledger entries on the accounts below that carry a stripeRef are added up per
// Stripe object and compared with the net of its balance transactions. A
// charge therefore matches once its processing fee is in the ledger too.

export const SETTLEMENT_ACCOUNTS = ["PLATFORM_CASH", "PAYOUT_CLEARING", "REFUND_CLEARING"] as const;

export interface ReconcileEntry {
  journalId: string;
  account: string;
  amountCents: number;
  stripeRef: string | null;
  simulated: boolean;
}

export interface ReconcileTransaction {
  id: string;
  /** Stripe's name for it, such as charge, transfer or transfer_refund. */
  type?: string;
  netCents: number;
  sourceId: string | null;
}

export interface ReconcileTransfer {
  id: string;
  amountCents: number;
  transferGroup: string | null;
}

export type ReconcileStatus = "matched" | "amount_differs" | "missing_in_stripe" | "missing_in_ledger" | "no_stripe_ref";

export interface ReconcileRow {
  stripeRef: string | null;
  journalIds: string[];
  transferGroup: string | null;
  ledgerCents: number;
  stripeCents: number;
  /** Ledger minus Stripe. */
  varianceCents: number;
  status: ReconcileStatus;
  /** Filled in by reconcile.ts when it's known. */
  orderId?: string | null;
}

export interface ReconcileInput {
  entries: ReconcileEntry[];
  transactions: ReconcileTransaction[];
  transfers: ReconcileTransfer[];
  /** Stripe objects that belong to one of our orders, for the ones their type doesn't give away. */
  ours?: ReadonlySet<string>;
}

export interface ReconcileSummary {
  matched: number;
  /** Everything that didn't match, largest difference first. */
  variances: ReconcileRow[];
  /** Differences added up without their signs, so they can't cancel out. */
  totalVarianceCents: number;
}

export interface ReconcileCounts {
  /** Simulated ledger entries that were left out. */
  simulatedSkipped: number;
  /** Stripe activity with no ledger entry that isn't ours. Memberships and book sales use the same Stripe account, so this isn't an error by itself. */
  otherStripe: { count: number; netCents: number };
}

export type ReconcileReport = ReconcileSummary & ReconcileCounts;

export function isSettlement(account: string): boolean {
  return (SETTLEMENT_ACCOUNTS as readonly string[]).includes(account);
}

/** Only the marketplace makes transfers, so everything about one is ours: transfer, transfer_refund (a reversal) and so on. */
export const isTransferType = (type: string | undefined): boolean => type !== undefined && type.startsWith("transfer");

export function compareRows(input: ReconcileInput): { rows: ReconcileRow[] } & ReconcileCounts {
  const real = input.entries.filter((e) => !e.simulated);
  const byRef = new Map<string, { cents: number; journals: Set<string> }>();
  const noRef = new Map<string, number>();
  for (const e of real) {
    if (!isSettlement(e.account)) continue;
    if (!e.stripeRef) {
      noRef.set(e.journalId, (noRef.get(e.journalId) ?? 0) + e.amountCents);
      continue;
    }
    const group = byRef.get(e.stripeRef) ?? { cents: 0, journals: new Set<string>() };
    group.cents += e.amountCents;
    group.journals.add(e.journalId);
    byRef.set(e.stripeRef, group);
  }

  const stripe = new Map<string, number>();
  const seen = new Set<string>();
  const otherStripe = { count: 0, netCents: 0 };
  const transfers = new Map(input.transfers.map((t) => [t.id, t]));
  for (const t of input.transactions) {
    if (seen.has(t.id)) continue;
    seen.add(t.id);
    const ref = t.sourceId ?? t.id;
    if (byRef.has(ref) || transfers.has(ref) || input.ours?.has(ref) || isTransferType(t.type)) {
      stripe.set(ref, (stripe.get(ref) ?? 0) + t.netCents);
    } else {
      otherStripe.count += 1;
      otherStripe.netCents += t.netCents;
    }
  }

  const rows: ReconcileRow[] = [];
  const row = (stripeRef: string | null, journalIds: string[], ledgerCents: number, stripeCents: number, status: ReconcileStatus) =>
    rows.push({ stripeRef, journalIds, transferGroup: (stripeRef && transfers.get(stripeRef)?.transferGroup) || null, ledgerCents, stripeCents, varianceCents: ledgerCents - stripeCents, status });

  for (const [ref, group] of byRef) {
    const found = stripe.get(ref);
    const status = found === undefined ? "missing_in_stripe" : found === group.cents ? "matched" : "amount_differs";
    row(ref, [...group.journals].sort(), group.cents, found ?? 0, status);
  }
  for (const t of transfers.values()) if (!byRef.has(t.id)) row(t.id, [], 0, stripe.get(t.id) ?? -t.amountCents, "missing_in_ledger");
  // One that came and went, such as a refund that failed, moved nothing.
  for (const [ref, cents] of stripe) if (cents !== 0 && !byRef.has(ref) && !transfers.has(ref)) row(ref, [], 0, cents, "missing_in_ledger");
  for (const [journalId, cents] of noRef) if (cents !== 0) row(null, [journalId], cents, 0, "no_stripe_ref");
  return { rows, simulatedSkipped: input.entries.length - real.length, otherStripe };
}

const bySize = (a: ReconcileRow, b: ReconcileRow) => Math.abs(b.varianceCents) - Math.abs(a.varianceCents) || String(a.stripeRef).localeCompare(String(b.stripeRef));

export function summarize(rows: ReconcileRow[]): ReconcileSummary {
  const variances = rows.filter((r) => r.status !== "matched").sort(bySize);
  return { matched: rows.length - variances.length, variances, totalVarianceCents: variances.reduce((sum, r) => sum + Math.abs(r.varianceCents), 0) };
}

export function compareLedger(input: ReconcileInput): ReconcileReport {
  const { rows, ...counts } = compareRows(input);
  return { ...summarize(rows), ...counts };
}

/** Journals that don't add up to zero. postJournal() makes this impossible, so any result needs a look. */
export function unbalancedJournals(entries: Pick<ReconcileEntry, "journalId" | "amountCents">[]): { journalId: string; offByCents: number }[] {
  const sums = new Map<string, number>();
  for (const e of entries) sums.set(e.journalId, (sums.get(e.journalId) ?? 0) + e.amountCents);
  return [...sums].filter(([, cents]) => cents !== 0).map(([journalId, offByCents]) => ({ journalId, offByCents }));
}
