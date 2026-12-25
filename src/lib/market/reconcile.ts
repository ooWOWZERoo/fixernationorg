// Compares the marketplace ledger with Stripe. Read-only: it never changes either one.
import { db } from "@/lib/db";
import { errorKind } from "./connect-errors";
import { MarketRuleError } from "./errors";
import { getGateway, type StripeGateway } from "./gateway";
import { OUR_TRANSFER_GROUP, isSimId } from "./gateway/guards";
import type { BalanceTransactionInfo, TransferInfo } from "./gateway/types";
import { compareRows, SETTLEMENT_ACCOUNTS, summarize, unbalancedJournals, type ReconcileCounts, type ReconcileRow, type ReconcileSummary } from "./reconcile-core";
import { isRealSeller } from "./seller-rules";

export const MAX_RECONCILE_DAYS = 31;
const PAGE = 100;
const MAX_PAGES = 50;
const MAX_ENTRIES = 20_000;
export const MAX_LOOKUPS = 200;
const MAX_UNCONFIRMED = 100;

export interface UnbalancedJournal {
  journalId: string;
  offByCents: number;
}

/** We asked Stripe to take money back from a seller and never heard if it did. Then the refund it was for failed, or the dispute was won. */
export interface UnconfirmedReversal {
  reversalId: string;
  refundId: string | null;
  orderId: string;
  stripeTransferId: string | null;
  amountCents: number;
  createdAt: string;
}

export interface ReconcileSection extends ReconcileSummary {
  unbalanced: UnbalancedJournal[];
  unconfirmed: UnconfirmedReversal[];
}

export interface LedgerReconciliation extends ReconcileSection, ReconcileCounts {
  from: string;
  to: string;
  /** Test sellers' orders. Never part of the figures above. */
  test: ReconcileSection;
  /** Didn't match at first, and there were too many to look up. Not listed as differences, because they may be fine. */
  unchecked: number;
  /** True when a limit was hit or Stripe didn't answer something, so the report doesn't cover everything. */
  incomplete: boolean;
}

export const problemCount = (s: ReconcileSection): number => s.variances.length + s.unbalanced.length + s.unconfirmed.length;

/** What the audit log keeps about a run. */
export const reconcileAudit = (r: LedgerReconciliation) => ({
  from: r.from, to: r.to, matched: r.matched, varianceCount: r.variances.length, totalVarianceCents: r.totalVarianceCents, unbalancedCount: r.unbalanced.length, unconfirmedCount: r.unconfirmed.length,
  testProblemCount: problemCount(r.test), simulatedSkipped: r.simulatedSkipped, unchecked: r.unchecked, incomplete: r.incomplete,
});

type Page<T> = { data: T[]; hasMore: boolean };

/** Reads every page, up to the limit or until time is up. */
async function readAll<T extends { id: string }>(read: (startingAfter?: string) => Promise<Page<T>>, stopAt: number): Promise<{ data: T[]; complete: boolean }> {
  const data: T[] = [];
  for (let i = 0; i < MAX_PAGES && Date.now() < stopAt; i++) {
    const page = await read(data[data.length - 1]?.id);
    data.push(...page.data);
    if (!page.hasMore || page.data.length === 0) return { data, complete: true };
  }
  return { data, complete: false };
}

const notFound = (err: unknown): boolean => (err as { code?: unknown } | null)?.code === "resource_missing";
const strings = (list: (string | null | undefined)[]): string[] => [...new Set(list.filter((v): v is string => !!v))];

/** Who something is about. A seller is only set when it's about that one seller. */
interface About {
  orderId: string | null;
  sellerId: string | null;
}

const isOurGroup = (g: string | null): boolean => g !== null && g.startsWith(OUR_TRANSFER_GROUP);

/**
 * A refund or dispute names its charge but not the order. When we never recorded that charge
 * either, only the charge itself can say if it's one of ours. Not complete when Stripe didn't say.
 */
async function groupsOfCharges(gw: StripeGateway, transactions: BalanceTransactionInfo[], known: ReadonlySet<string>, stopAt: number, max: number): Promise<{ groups: Map<string, string | null>; complete: boolean }> {
  const groups = new Map<string, string | null>();
  for (const t of transactions) if (t.sourceId && t.transferGroup) groups.set(t.sourceId, t.transferGroup);
  const unknown = transactions.filter((t) => t.chargeId && !t.transferGroup && !known.has(t.chargeId) && !known.has(t.paymentIntentId ?? "") && !groups.has(t.chargeId));
  const wanted = strings(unknown.map((t) => t.chargeId));
  let complete = wanted.length <= max;
  for (const id of wanted.slice(0, max)) {
    if (Date.now() >= stopAt) return { groups, complete: false };
    try {
      groups.set(id, (await gw.retrieveCharge(id)).transferGroup);
    } catch (err) {
      console.error("[market] couldn't look up a charge:", id, errorKind(err));
      complete = false;
    }
  }
  return { groups, complete };
}

/** Which of Stripe's records belong to our orders, for the ones the ledger doesn't mention. */
async function traceToOrders(gw: StripeGateway, transactions: BalanceTransactionInfo[], transfers: TransferInfo[], stopAt: number, maxLookups: number): Promise<{ ours: Set<string>; about: Map<string, About>; complete: boolean }> {
  const ours = new Set<string>();
  const about = new Map<string, About>();
  const [payments, sent] = await Promise.all([
    db.marketPayment.findMany({
      where: { OR: [{ stripePaymentIntentId: { in: strings(transactions.map((t) => t.paymentIntentId)) } }, { stripeChargeId: { in: strings(transactions.flatMap((t) => [t.sourceId, t.chargeId])) } }] },
      select: { orderId: true, stripePaymentIntentId: true, stripeChargeId: true },
    }),
    db.marketTransfer.findMany({ where: { stripeTransferId: { in: strings(transactions.map((t) => t.transferId)) } }, select: { stripeTransferId: true, sellerId: true, subOrder: { select: { orderId: true } } } }),
  ]);
  const { groups, complete } = await groupsOfCharges(gw, transactions, new Set(payments.flatMap((p) => strings([p.stripePaymentIntentId, p.stripeChargeId]))), stopAt, maxLookups);
  const groupOf = (t: BalanceTransactionInfo) => t.transferGroup ?? groups.get(t.chargeId ?? "") ?? null;
  const orders = await db.marketOrder.findMany({ where: { transferGroup: { in: strings([...transactions.map(groupOf), ...transfers.map((t) => t.transferGroup)]).filter(isOurGroup) } }, select: { id: true, transferGroup: true } });
  const byGroup = new Map(orders.map((o) => [o.transferGroup, o.id]));
  const byPayment = new Map(payments.flatMap((p) => strings([p.stripePaymentIntentId, p.stripeChargeId]).map((id) => [id, p.orderId] as const)));
  const byTransfer = new Map(sent.map((t) => [t.stripeTransferId, { orderId: t.subOrder.orderId, sellerId: t.sellerId }]));

  for (const t of transfers) about.set(t.id, { orderId: byGroup.get(t.transferGroup ?? "") ?? null, sellerId: null });
  for (const t of transactions) {
    if (!t.sourceId) continue;
    const group = groupOf(t);
    const orderId = byGroup.get(group ?? "") ?? byPayment.get(t.paymentIntentId ?? "") ?? byPayment.get(t.sourceId) ?? byPayment.get(t.chargeId ?? "") ?? null;
    if (orderId || isOurGroup(group)) ours.add(t.sourceId);
    const known = byTransfer.get(t.transferId) ?? (orderId ? { orderId, sellerId: null } : null);
    if (known) about.set(t.sourceId, known);
  }
  return { ours, about, complete };
}

/** Says whether something is about test sellers only. An order they share with a real seller counts as real. */
async function testSellerCheck(all: Iterable<About>): Promise<(a: About | undefined) => boolean> {
  const sellers = (await db.seller.findMany({ where: { isTest: true }, select: { id: true, isTest: true } })).filter((s) => !isRealSeller(s));
  if (sellers.length === 0) return () => false;
  const testSellers = new Set(sellers.map((s) => s.id));
  const orders = await db.marketOrder.findMany({
    where: { id: { in: strings([...all].map((a) => a.orderId)) }, subOrders: { some: { sellerId: { in: [...testSellers] } } } },
    select: { id: true, subOrders: { select: { sellerId: true } } },
  });
  const testOrders = new Set(orders.filter((o) => o.subOrders.every((s) => testSellers.has(s.sellerId))).map((o) => o.id));
  return (a) => (a?.sellerId ? testSellers.has(a.sellerId) : !!a?.orderId && testOrders.has(a.orderId));
}

const findUnconfirmed = (to: Date) =>
  db.marketTransferReversal.findMany({
    where: { status: "PENDING", createdAt: { lt: to }, OR: [{ refund: { status: "FAILED" } }, { chargeback: { stripeStatus: { in: ["won", "warning_closed"] } } }], transfer: { simulated: false } },
    orderBy: { createdAt: "asc" }, take: MAX_UNCONFIRMED,
    select: { id: true, refundId: true, amountCents: true, createdAt: true, transfer: { select: { stripeTransferId: true, sellerId: true, subOrder: { select: { orderId: true } } } } },
  });

const select = { journalId: true, account: true, amountCents: true, stripeRef: true, simulated: true, orderId: true, sellerId: true } as const;

export interface ReconcileOptions {
  from: Date;
  to: Date;
  /** Stop asking Stripe after this moment and report what's done as incomplete. */
  stopAt?: number;
  maxLookups?: number;
}

/** `from` is included, `to` is not. */
export async function reconcileLedger({ from, to, stopAt = Infinity, maxLookups = MAX_LOOKUPS }: ReconcileOptions, gateway?: StripeGateway): Promise<LedgerReconciliation> {
  const span = to.getTime() - from.getTime();
  if (!(span > 0) || span > MAX_RECONCILE_DAYS * 86_400_000) {
    throw new MarketRuleError("reconcile_range", "Choose a range of up to " + MAX_RECONCILE_DAYS + " days.", 400);
  }
  const entries = await db.marketLedgerEntry.findMany({
    where: { createdAt: { gte: from, lt: to } },
    select,
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: MAX_ENTRIES + 1,
  });
  let incomplete = entries.length > MAX_ENTRIES;
  // A cut-off list could split the last journal, so don't judge balance on it.
  const unbalanced = incomplete ? [] : unbalancedJournals(entries);

  const gw = gateway ?? (await getGateway());
  if (gw.kind === "simulated" && entries.some((e) => !e.simulated)) {
    throw new MarketRuleError("reconcile_needs_stripe", "This range has real ledger entries, but Stripe mode is set to simulated. Switch it to test and run this again.");
  }

  let transactions: BalanceTransactionInfo[] = [];
  let transfers: TransferInfo[] = [];
  if (gw.kind !== "simulated") {
    const range = { createdFrom: Math.floor(from.getTime() / 1000), createdTo: Math.floor(to.getTime() / 1000), limit: PAGE };
    const [t, r] = await Promise.all([
      readAll((startingAfter) => gw.listBalanceTransactions({ ...range, startingAfter }), stopAt),
      readAll((startingAfter) => gw.listTransfers({ ...range, startingAfter }), stopAt),
    ]);
    if (!t.complete || !r.complete) incomplete = true;
    [transactions, transfers] = [t.data, r.data];
  }

  const { ours, about, complete } = await traceToOrders(gw, transactions, transfers, stopAt, maxLookups);
  if (!complete) incomplete = true;
  const first = compareRows({ entries, transactions, transfers, ours });

  // The two sides record a payment at slightly different times, and a refund or a fee can come on
  // another day. So whatever doesn't match is compared again with everything both sides ever had on it.
  const canLookUp = (r: ReconcileRow) => r.stripeRef !== null && !r.stripeRef.startsWith("txn_") && !isSimId(r.stripeRef);
  const open = summarize(first.rows).variances;
  const wanted = open.filter(canLookUp).map((r) => r.stripeRef!);
  const looked = new Set<string>();
  const history: BalanceTransactionInfo[] = [];
  for (const sourceId of wanted.slice(0, maxLookups)) {
    if (Date.now() >= stopAt) break;
    try {
      const all = await readAll((startingAfter) => gw.listBalanceTransactions({ sourceId, limit: PAGE, startingAfter }), Infinity);
      history.push(...all.data);
    } catch (err) {
      if (!notFound(err)) throw err; // an outage is not a missing payment
    }
    looked.add(sourceId);
  }
  const unchecked = wanted.length - looked.size;
  if (unchecked > 0) incomplete = true;
  const recorded = await db.marketLedgerEntry.findMany({ where: { stripeRef: { in: [...looked] }, simulated: false, account: { in: [...SETTLEMENT_ACCOUNTS] } }, select });
  const second = compareRows({ entries: recorded, transactions: history, transfers: transfers.filter((t) => looked.has(t.id)), ours });
  const rows = [...first.rows.filter((r) => r.status === "matched" || !canLookUp(r)), ...second.rows];

  // Whose is it? The ledger knows best, then what Stripe's own record led to.
  const journals = new Map<string, About>();
  for (const e of [...entries, ...recorded]) {
    if (e.stripeRef) about.set(e.stripeRef, { orderId: e.orderId, sellerId: e.sellerId });
    if (e.orderId && !journals.has(e.journalId)) journals.set(e.journalId, { orderId: e.orderId, sellerId: null });
  }
  const aboutRow = (r: ReconcileRow) => (r.stripeRef ? about.get(r.stripeRef) : journals.get(r.journalIds[0]));
  const isTest = await testSellerCheck([...about.values(), ...journals.values()]);
  const unconfirmed = (await findUnconfirmed(to)).map((r) => ({
    about: { orderId: r.transfer.subOrder.orderId, sellerId: r.transfer.sellerId },
    row: { reversalId: r.id, refundId: r.refundId, orderId: r.transfer.subOrder.orderId, stripeTransferId: r.transfer.stripeTransferId, amountCents: r.amountCents, createdAt: r.createdAt.toISOString() },
  }));
  const section = (test: boolean): ReconcileSection => ({
    ...summarize(rows.filter((r) => isTest(aboutRow(r)) === test).map((r) => ({ ...r, orderId: aboutRow(r)?.orderId ?? null }))),
    unbalanced: unbalanced.filter((u) => isTest(journals.get(u.journalId)) === test),
    unconfirmed: unconfirmed.filter((u) => isTest(u.about) === test).map((u) => u.row),
  });

  return { from: from.toISOString(), to: to.toISOString(), ...section(false), test: section(true), simulatedSkipped: first.simulatedSkipped, otherStripe: first.otherStripe, unchecked, incomplete };
}
