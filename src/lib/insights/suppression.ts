// Summary tiles and plain-language insights for /admin/suppression and
// /admin/blocked-emails.

import type { InsightData, StatTileData } from "@/components/dashboard/parts";
import { plural } from "@/lib/admin-stats";
import { sinceLabel } from "./queue-common";

export interface SuppressionSummary {
  /** Records that have not been lifted. */
  active: number;
  /** Records added in the last 7 days, lifted or not. */
  addedLast7Days: number;
  /** Active records by SuppressionType. */
  bounces: number;
  complaints: number;
  unsubscribes: number;
  manual: number;
  failures24h: number;
  lastFailureAt: string | null;
  lastSuccessAt: string | null;
}

export const EMPTY_SUPPRESSION_SUMMARY: SuppressionSummary = {
  active: 0,
  addedLast7Days: 0,
  bounces: 0,
  complaints: 0,
  unsubscribes: 0,
  manual: 0,
  failures24h: 0,
  lastFailureAt: null,
  lastSuccessAt: null,
};

/** True when email is still failing: a failure in the last 24 hours and no successful send since. */
export function emailStillFailing(s: Pick<SuppressionSummary, "failures24h" | "lastFailureAt" | "lastSuccessAt">): boolean {
  if (s.failures24h <= 0) return false;
  if (!s.lastSuccessAt || !s.lastFailureAt) return true;
  return new Date(s.lastSuccessAt).getTime() <= new Date(s.lastFailureAt).getTime();
}

export function suppressionTiles(s: SuppressionSummary, now: number): StatTileData[] {
  const failing = emailStillFailing(s);
  return [
    {
      label: "Active suppressions",
      value: s.active,
      hint: `${plural(s.unsubscribes, "unsubscribe")}, ${s.manual} added by hand`,
    },
    { label: "Added in 7 days", value: s.addedLast7Days, hint: "Last 7 days" },
    { label: "Bounces", value: s.bounces, hint: "Active, address did not accept mail" },
    { label: "Complaints", value: s.complaints, hint: "Active, marked as spam" },
    {
      label: "Email failures, 24 h",
      value: s.failures24h,
      hint: `Last successful send: ${sinceLabel(s.lastSuccessAt, now)}`,
      tone: failing ? "action" : s.failures24h > 0 ? "watch" : undefined,
    },
  ];
}

export function suppressionInsights(s: SuppressionSummary): InsightData[] {
  if (!emailStillFailing(s)) return [];
  return [
    {
      id: "email-still-failing",
      tone: "action",
      text: `${plural(s.failures24h, "email failed", "emails failed")} to send in the last 24 hours, and none has gone out since the last failure.`,
      href: "/admin",
      linkLabel: "See the failure details",
    },
  ];
}

export interface BlockedEmailInput {
  createdAt: string;
}

export function blockedEmailTiles(rows: BlockedEmailInput[], now: number): StatTileData[] {
  const weekAgo = now - 7 * 24 * 60 * 60 * 1000;
  const added = rows.filter((r) => new Date(r.createdAt).getTime() >= weekAgo).length;
  return [
    { label: "Blocked addresses", value: rows.length, hint: "Applications from these are rejected" },
    { label: "Added in 7 days", value: added, hint: "Last 7 days" },
  ];
}
