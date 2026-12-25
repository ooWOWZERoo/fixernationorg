import type { NextApiRequest, NextApiResponse } from "next";
import { LedgerAccount } from "@prisma/client";
import { z } from "zod";
import { db } from "@/lib/db";
import { requireStaff } from "@/lib/analytics/admin-auth";
import { badInput } from "@/lib/market/admin-api";
import { openCheckDays } from "@/lib/market/reconcile-daily";

const PAGE_SIZE = 50;
const id = z.string().min(1).max(200);
const querySchema = z.object({
  journalId: id.optional(),
  account: z.nativeEnum(LedgerAccount).optional(),
  sellerId: id.optional(),
  orderId: id.optional(),
  page: z.coerce.number().int().min(1).max(10000).default(1),
});

// GET: ledger entries, newest first, or every entry of one journal with ?journalId=. Any admin. Read-only.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }
  if (!(await requireStaff(req, res))) return;
  const parsed = querySchema.safeParse(req.query);
  if (!parsed.success) return badInput(res, parsed.error);
  const { journalId, page, ...filters } = parsed.data;
  const include = { seller: { select: { displayName: true } } };

  if (journalId) {
    const entries = await db.marketLedgerEntry.findMany({ where: { journalId }, include, orderBy: { idempotencyKey: "asc" } });
    if (entries.length === 0) return res.status(404).json({ error: "That journal isn't in the ledger." });
    return res.status(200).json({ journalId, entries, sumCents: entries.reduce((sum, e) => sum + e.amountCents, 0) });
  }

  const [total, entries, simulatedCount, lastRun, openDays] = await Promise.all([
    db.marketLedgerEntry.count({ where: filters }),
    db.marketLedgerEntry.findMany({
      where: filters,
      include,
      orderBy: [{ createdAt: "desc" }, { idempotencyKey: "asc" }],
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
    }),
    db.marketLedgerEntry.count({ where: { ...filters, simulated: true } }),
    db.auditLog.findFirst({
      where: { action: "market.ledger.reconciled" },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true, metadata: true },
    }),
    openCheckDays(),
  ]);
  return res.status(200).json({ entries, total, simulatedCount, lastRun, openDays, page, pageSize: PAGE_SIZE });
}
