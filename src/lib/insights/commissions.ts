// Hero line, summary tiles and plain-language insights for /admin/commissions.
// Works from the approved entries the page holds, so the numbers follow the
// page as entries are paid or put on hold.

import type { InsightData, StatTileData } from "@/components/dashboard/parts";
import { ageLabel, plural } from "@/lib/admin-stats";
import { oldestDays, usd2 } from "./queue-common";

export const PAYOUT_QUEUE_ID = "payout-queue";

export interface ApprovedEntryInput {
  approvedAt: string | null;
  createdAt: string;
  commissionAmount: string;
}

export interface PaidThisMonth {
  amount: number;
  count: number;
}

export interface CommissionSummary {
  approvedCount: number;
  approvedTotal: number;
  affiliateCount: number;
  oldestApprovedDays: number | null;
  paidThisMonth: PaidThisMonth;
}

export function summarizeCommissions(
  entries: ApprovedEntryInput[],
  affiliateCount: number,
  paidThisMonth: PaidThisMonth,
  now: number
): CommissionSummary {
  return {
    approvedCount: entries.length,
    approvedTotal: entries.reduce((sum, e) => sum + (parseFloat(e.commissionAmount) || 0), 0),
    affiliateCount,
    oldestApprovedDays: oldestDays(
      entries.map((e) => e.approvedAt ?? e.createdAt),
      now
    ),
    paidThisMonth,
  };
}

export function commissionHero(s: CommissionSummary): { line: string; href: string; linkLabel: string; needsAction: boolean } {
  if (s.approvedCount > 0) {
    const oldest = s.oldestApprovedDays !== null ? ` The oldest has waited ${ageLabel(s.oldestApprovedDays)}.` : "";
    return {
      line: `Approved ${s.approvedCount === 1 ? "entry" : "entries"} worth ${usd2(s.approvedTotal)}, across ${plural(s.affiliateCount, "affiliate")}.${oldest}`,
      href: `#${PAYOUT_QUEUE_ID}`,
      linkLabel: "Go to the queue",
      needsAction: true,
    };
  }
  return {
    line: "Nothing is approved and waiting for payout.",
    href: "/admin/affiliates",
    linkLabel: "View affiliates",
    needsAction: false,
  };
}

export function commissionTiles(s: CommissionSummary): StatTileData[] {
  return [
    {
      label: "Oldest approved",
      value: s.oldestApprovedDays === null ? "—" : s.oldestApprovedDays === 0 ? "Today" : `${s.oldestApprovedDays}d`,
      hint: s.oldestApprovedDays === null ? "No entries waiting" : "Waiting for payout",
    },
    {
      label: "Paid this month",
      value: usd2(s.paidThisMonth.amount),
      hint: plural(s.paidThisMonth.count, "entry", "entries"),
    },
  ];
}

export function commissionInsights(s: CommissionSummary): InsightData[] {
  if (s.approvedCount <= 0 || s.oldestApprovedDays === null || s.oldestApprovedDays <= 7) return [];
  return [
    {
      id: "oldest-approved-commission",
      tone: "watch",
      text: `The oldest approved commission has waited ${ageLabel(s.oldestApprovedDays)} for payout.`,
      href: `#${PAYOUT_QUEUE_ID}`,
      linkLabel: "Go to the queue",
    },
  ];
}
