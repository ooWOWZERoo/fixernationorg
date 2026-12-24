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
}

export interface ReconcileReport {
  matched: number;
  /** Everything that didn't match, largest difference first. */
  variances: ReconcileRow[];
  /** Differences added up without their signs, so they can't cancel out. */
  totalVarianceCents: number;
  /** Simulated ledger entries that were left out. */
  simulatedSkipped: number;
  /** Stripe activity with no ledger entry that isn't a transfer. Memberships and book sales use the same Stripe account, so this isn't an error by itself. */
  otherStripe: { count: number; netCents: number };
}

export function isSettlement(account: string): boolean {
  return (SETTLEMENT_ACCOUNTS as readonly string[]).includes(account);
}

export function compareLedger(input: { entries: ReconcileEntry[]; transactions: ReconcileTransaction[]; transfers: ReconcileTransfer[] }): ReconcileReport {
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
  const other = { count: 0, netCents: 0 };
  const transfers = new Map(input.transfers.map((t) => [t.id, t]));
  for (const t of input.transactions) {
    if (seen.has(t.id)) continue;
    seen.add(t.id);
    if (t.sourceId && (byRef.has(t.sourceId) || transfers.has(t.sourceId))) {
      stripe.set(t.sourceId, (stripe.get(t.sourceId) ?? 0) + t.netCents);
    } else {
      other.count += 1;
      other.netCents += t.netCents;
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
  // Only the marketplace makes transfers, so one the ledger doesn't know about is a real problem.
  for (const t of transfers.values()) {
    if (!byRef.has(t.id)) row(t.id, [], 0, stripe.get(t.id) ?? -t.amountCents, "missing_in_ledger");
  }
  for (const [journalId, cents] of noRef) if (cents !== 0) row(null, [journalId], cents, 0, "no_stripe_ref");

  const variances = rows
    .filter((r) => r.status !== "matched")
    .sort((a, b) => Math.abs(b.varianceCents) - Math.abs(a.varianceCents) || String(a.stripeRef).localeCompare(String(b.stripeRef)));
  return {
    matched: rows.length - variances.length,
    variances,
    totalVarianceCents: variances.reduce((sum, r) => sum + Math.abs(r.varianceCents), 0),
    simulatedSkipped: input.entries.length - real.length,
    otherStripe: other,
  };
}

/** Journals that don't add up to zero. postJournal() makes this impossible, so any result needs a look. */
export function unbalancedJournals(entries: Pick<ReconcileEntry, "journalId" | "amountCents">[]): { journalId: string; offByCents: number }[] {
  const sums = new Map<string, number>();
  for (const e of entries) sums.set(e.journalId, (sums.get(e.journalId) ?? 0) + e.amountCents);
  return [...sums].filter(([, cents]) => cents !== 0).map(([journalId, offByCents]) => ({ journalId, offByCents }));
}
