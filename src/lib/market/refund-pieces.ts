// The refunds behind one case decision. Usually there's one. A booking paid as a deposit and a balance can need two,
// one for each charge, and either of them can be refused on its own. One that didn't get there is sent again as a new
// refund of the same decision, so every try stays on record and only one for each charge can count.
import type { MarketRefund, Prisma } from "@prisma/client";
import { againPrefix, firstIdOf } from "./refund-again";

type Tx = Prisma.TransactionClient;

const UUID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const DECISION = new RegExp("^(?:again:[^:]+:of:)?((?:case|again:[^:]+):" + UUID + ")(?::|$)");
/** The decision a refund belongs to, by its nonce, or null when no case asked for it. */
export const decisionNonceOf = (nonce: string): string | null => DECISION.exec(nonce)?.[1] ?? null;

/** For sending one of a decision's refunds again. `n` counts all its refunds, so two people at once pick the same one. */
export const restNonce = (decisionNonce: string, bookedId: string | null, n: number): string => (bookedId ? againPrefix(bookedId) + "of:" : "") + decisionNonce + ":try" + n;

type Row = Pick<MarketRefund, "id" | "nonce" | "paymentId" | "amountCents" | "status" | "settledAt" | "failure" | "createdAt">;

export interface Unsent<R> {
  /** The last try. */
  refund: R;
  /** The try the seller was charged for, when the bank sent it back. Null when Stripe never took one. */
  bookedId: string | null;
}

export interface Progress<R> {
  /**
   * none: nothing was saved. open: at least one is still running. done: all of it went out and everything is settled.
   * failed: nothing went out, so a new recommendation is needed. part: some of it went out or was charged, and the rest has to be sent again.
   */
  state: "none" | "open" | "done" | "failed" | "part";
  /** One for each charge: the one that counts, or else the last try. In the order they were made. */
  pieces: R[];
  unsent: Unsent<R>[];
  sentCents: number;
}

/** `rows` oldest first. `booked` has the ids of those in the ledger. */
export function refundProgress<R extends Row>(rows: R[], booked: ReadonlySet<string>, approvedCents: number | null): Progress<R> {
  const charges = [...new Set(rows.map((r) => r.paymentId))].map((id) => rows.filter((r) => r.paymentId === id));
  const pieces = charges.map((own) => own.find((r) => r.status !== "FAILED") ?? own[own.length - 1]);
  const unsent = pieces.flatMap((refund, i) => (refund.status === "FAILED" ? [{ refund, bookedId: charges[i].find((r) => booked.has(r.id) && firstIdOf(r.nonce) === null)?.id ?? null }] : []));
  const sentCents = rows.reduce((n, r) => (r.status === "FAILED" ? n : n + r.amountCents), 0);
  const state = () => {
    if (pieces.length === 0) return "none";
    if (pieces.some((r) => r.status !== "FAILED" && r.settledAt === null)) return "open";
    if (unsent.length === 0) return pieces.reduce((n, r) => n + r.amountCents, 0) === approvedCents ? "done" : "part";
    // A single refund that came back gets a recommendation of its own (see CameBack in case-decisions.ts).
    return unsent.length === pieces.length && (pieces.length === 1 || unsent.every((u) => u.bookedId === null)) ? "failed" : "part";
  };
  return { state: state(), pieces, unsent, sentCents };
}

export interface OrderRefunds {
  rows: MarketRefund[];
  booked: ReadonlySet<string>;
}

/** Every refund cases asked for on an order, oldest first, and which of them are in the ledger. */
export async function caseRefunds(tx: Tx, orderId: string): Promise<OrderRefunds> {
  const rows = (await tx.marketRefund.findMany({ where: { orderId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] })).filter((r) => decisionNonceOf(r.nonce) !== null);
  const entries = rows.length === 0 ? [] : await tx.marketLedgerEntry.findMany({ where: { journalId: { in: rows.map((r) => "refund:" + r.id) } }, distinct: ["journalId"], select: { journalId: true } });
  return { rows, booked: new Set(entries.map((e) => e.journalId.slice("refund:".length))) };
}

export const ofDecision = (all: OrderRefunds, nonce: string): MarketRefund[] => all.rows.filter((r) => decisionNonceOf(r.nonce) === nonce);
export const progressOf = (all: OrderRefunds, d: { refundNonce: string; approvedRefundCents: number | null }) => refundProgress(ofDecision(all, d.refundNonce), all.booked, d.approvedRefundCents);
