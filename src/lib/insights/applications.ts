// Summary tiles and plain-language insights for /admin/applications.
// Pure functions over numbers the page loads; nothing here touches the database.

import type { InsightData, StatTileData } from "@/components/dashboard/parts";
import { ageLabel, daysSince, plural } from "@/lib/admin-stats";
import { oldestDays } from "./queue-common";

export const WAIT_DAYS = 7;
export const STALE_INFO_DAYS = 14;

export interface QueueRowInput {
  type: string;
  /** When the application started waiting: submittedAt, falling back to createdAt. */
  waitingSince: string;
}

export interface InfoRowInput {
  /** Latest sign of activity: newest application event, else reviewedAt, submittedAt or createdAt. */
  lastActivity: string;
}

export interface ApplicationSummary {
  queueCount: number;
  oldestWaitingDays: number | null;
  waitingOverWeek: number;
  staleInfoRequests: number;
  providers: number;
  ambassadors: number;
  affiliates: number;
  avgReviewDays: number | null;
}

export const EMPTY_APPLICATION_SUMMARY: ApplicationSummary = {
  queueCount: 0,
  oldestWaitingDays: null,
  waitingOverWeek: 0,
  staleInfoRequests: 0,
  providers: 0,
  ambassadors: 0,
  affiliates: 0,
  avgReviewDays: null,
};

export function summarizeApplications(
  queue: QueueRowInput[],
  info: InfoRowInput[],
  avgReviewDays: number | null,
  now: number = Date.now()
): ApplicationSummary {
  return {
    queueCount: queue.length,
    oldestWaitingDays: oldestDays(
      queue.map((q) => q.waitingSince),
      now
    ),
    waitingOverWeek: queue.filter((q) => (daysSince(q.waitingSince, now) ?? 0) > WAIT_DAYS).length,
    staleInfoRequests: info.filter((i) => (daysSince(i.lastActivity, now) ?? 0) > STALE_INFO_DAYS).length,
    providers: queue.filter((q) => q.type === "PROVIDER").length,
    ambassadors: queue.filter((q) => q.type === "AMBASSADOR").length,
    affiliates: queue.filter((q) => q.type === "AFFILIATE").length,
    avgReviewDays,
  };
}

function avgLabel(days: number | null): string {
  if (days === null) return "—";
  return days === 1 ? "1 day" : `${days} days`;
}

export function applicationTiles(s: ApplicationSummary): StatTileData[] {
  const split = [
    plural(s.providers, "provider"),
    plural(s.ambassadors, "ambassador"),
    ...(s.affiliates > 0 ? [plural(s.affiliates, "affiliate")] : []),
  ].join(", ");

  return [
    {
      label: "Oldest waiting",
      value: s.oldestWaitingDays === null ? "—" : s.oldestWaitingDays === 0 ? "Today" : `${s.oldestWaitingDays}d`,
      hint: s.oldestWaitingDays === null ? "Nothing in the review queue" : "In the review queue",
      tone: s.oldestWaitingDays !== null && s.oldestWaitingDays > WAIT_DAYS ? "action" : undefined,
      href: s.queueCount > 0 ? "/admin/applications?tab=QUEUE" : undefined,
    },
    {
      label: `Waiting over ${WAIT_DAYS} days`,
      value: s.waitingOverWeek,
      hint: "Still in the review queue",
      tone: s.waitingOverWeek > 0 ? "action" : undefined,
      href: s.waitingOverWeek > 0 ? "/admin/applications?tab=QUEUE" : undefined,
    },
    {
      label: "Waiting on applicant",
      value: s.staleInfoRequests,
      hint: `Info requested, quiet for over ${STALE_INFO_DAYS} days`,
      tone: s.staleInfoRequests > 0 ? "watch" : undefined,
      href: s.staleInfoRequests > 0 ? "/admin/applications?tab=ACTIVE" : undefined,
    },
    {
      label: "In the queue",
      value: s.queueCount,
      hint: s.queueCount > 0 ? split : "Providers and ambassadors",
    },
    {
      label: "Average time to review",
      value: avgLabel(s.avgReviewDays),
      hint: "Submitted to reviewed",
    },
  ];
}

export function applicationInsights(s: ApplicationSummary): InsightData[] {
  const out: InsightData[] = [];

  if (s.waitingOverWeek > 0) {
    const oldest = s.oldestWaitingDays !== null ? ` The oldest has waited ${ageLabel(s.oldestWaitingDays)}.` : "";
    out.push({
      id: "waiting-over-week",
      tone: "action",
      text: `${plural(s.waitingOverWeek, "application has", "applications have")} waited more than ${WAIT_DAYS} days for a review.${oldest}`,
      href: "/admin/applications?tab=QUEUE",
      linkLabel: "Open the queue",
    });
  }

  if (s.staleInfoRequests > 0) {
    out.push({
      id: "stale-info-requests",
      tone: "watch",
      text: `${plural(s.staleInfoRequests, "application is", "applications are")} waiting on the applicant, with no activity for more than ${STALE_INFO_DAYS} days.`,
      href: "/admin/applications?tab=ACTIVE",
      linkLabel: "See in-progress applications",
    });
  }

  return out;
}
