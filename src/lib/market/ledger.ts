import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import type { MarketAuditOptions } from "./audit-row";
import { postJournalWith, txLedgerStore, type JournalInput, type PostedJournal } from "./ledger-core";

export type { JournalEntryInput, JournalInput, PostedJournal } from "./ledger-core";

/**
 * The only way to write to the marketplace ledger. Pass `tx` to post inside an
 * order transaction; otherwise it opens its own. See postJournalWith().
 */
export async function postJournal(
  input: JournalInput,
  opts: { tx?: Prisma.TransactionClient; actor?: MarketAuditOptions["actor"] } = {},
): Promise<PostedJournal> {
  const run = (tx: Prisma.TransactionClient) => postJournalWith(txLedgerStore(tx, opts.actor ?? "system"), input);
  if (opts.tx) return run(opts.tx);
  try {
    return await db.$transaction(run);
  } catch (err) {
    // Someone else posted the same key first. Read again: a true replay
    // returns their journal, anything else is refused. This can't be done in a
    // caller's transaction, which Postgres has already aborted by now.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return db.$transaction(run);
    throw err;
  }
}
