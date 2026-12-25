// What affiliates are owed in commission, from the marketplace ledger. Read-only.
import { db } from "@/lib/db";
import { isRealSeller } from "./seller-rules";

export interface CommissionBalance {
  affiliateId: string;
  affiliate: string;
  /** Below zero, the affiliate was paid for a sale that was refunded later. */
  cents: number;
}

export interface CommissionGroup {
  totalCents: number;
  rows: CommissionBalance[];
}

export interface CommissionPayable {
  real: CommissionGroup;
  /** Sales by test sellers. */
  test: CommissionGroup;
  simulated: CommissionGroup;
}

/** Largest first. Someone whose balance is zero isn't listed. */
export async function loadCommissionPayable(): Promise<CommissionPayable> {
  const sums = await db.marketLedgerEntry.groupBy({ by: ["affiliateId", "sellerId", "simulated"], where: { account: "COMMISSION_PAYABLE" }, _sum: { amountCents: true } });
  const ids = <T extends string | null>(list: T[]) => [...new Set(list.filter((v): v is T & string => v !== null))];
  const [sellers, affiliates] = await Promise.all([
    db.seller.findMany({ where: { id: { in: ids(sums.map((s) => s.sellerId)) } }, select: { id: true, isTest: true } }),
    db.affiliateAssignment.findMany({ where: { id: { in: ids(sums.map((s) => s.affiliateId)) } }, select: { id: true, user: { select: { name: true, email: true } } } }),
  ]);
  const real = new Set(sellers.filter(isRealSeller).map((s) => s.id));
  const names = new Map(affiliates.map((a) => [a.id, a.user.name || a.user.email]));

  const totals = { real: new Map<string, number>(), test: new Map<string, number>(), simulated: new Map<string, number>() };
  for (const s of sums) {
    const kind = s.simulated ? "simulated" : s.sellerId === null || real.has(s.sellerId) ? "real" : "test";
    const key = s.affiliateId ?? "";
    totals[kind].set(key, (totals[kind].get(key) ?? 0) - (s._sum.amountCents ?? 0));
  }
  const group = (m: Map<string, number>): CommissionGroup => {
    const rows = [...m].filter(([, cents]) => cents !== 0).map(([affiliateId, cents]) => ({ affiliateId, affiliate: names.get(affiliateId) ?? "Unknown affiliate", cents }));
    rows.sort((a, b) => b.cents - a.cents || a.affiliateId.localeCompare(b.affiliateId));
    return { totalCents: rows.reduce((n, r) => n + r.cents, 0), rows };
  };
  return { real: group(totals.real), test: group(totals.test), simulated: group(totals.simulated) };
}
