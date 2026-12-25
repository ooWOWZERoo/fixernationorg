// Reports about listings: what a buyer may send, how many a day, and how an admin's queue is ordered.
// Pure: no database. The reporter's identity is read only by the admin queue (reports.ts); no seller view uses it.
import { z } from "zod";

export const REPORT_REASONS = ["PROHIBITED", "COUNTERFEIT", "UNSAFE", "MISLEADING", "IP_CLAIM", "OTHER"] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];
export type ReportStatus = "OPEN" | "ACTIONED" | "DISMISSED";

/** 10 reports per person in a day (OD17: any signed-in user, rate limited). */
export const REPORT_LIMIT = { max: 10, windowMs: 24 * 60 * 60 * 1000 } as const;
export const reportRateKey = (userId: string): string => "mkt-report:" + userId;
export const DETAILS_MAX = 1000;
export const RESOLUTION_MAX = 1000;

export const REASON_LABEL: Record<ReportReason, string> = {
  PROHIBITED: "It shouldn't be sold here",
  COUNTERFEIT: "It looks like a fake or a copy",
  UNSAFE: "It could hurt someone",
  MISLEADING: "The listing isn't honest about what it is",
  IP_CLAIM: "It uses my work or brand without permission",
  OTHER: "Something else",
};

/** Reasons an admin should look at first. */
export const URGENT_REASONS: readonly ReportReason[] = ["UNSAFE", "IP_CLAIM"];

export const REPORT_ACK = "Thanks for telling us. We'll take a look. We can't always say what we decide, but a person reads every report.";
/** Shown in the admin queue and to the owner. */
export const IP_CLAIM_NOTE =
  "An intellectual property claim only lands in this queue. This is not a DMCA process: Fixer Nation has no designated agent and no takedown notice procedure yet, so a rights holder isn't promised a legal response from here.";

export const reportInputSchema = z
  .object({
    reason: z.enum(REPORT_REASONS, { message: "Pick the reason that fits best." }),
    details: z.string().trim().max(DETAILS_MAX, "Keep it to " + DETAILS_MAX + " characters.").optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.reason === "OTHER" && (v.details ?? "").length < 10) {
      ctx.addIssue({ code: "custom", path: ["details"], message: "Tell us a little about what's wrong, at least a sentence." });
    }
  });
export type ReportInput = z.infer<typeof reportInputSchema>;

export const reportActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("dismiss"), reportId: z.string().min(1).max(64).optional(), resolution: z.string().trim().min(3, "Write why you're dismissing it.").max(RESOLUTION_MAX) }).strict(),
  z.object({ action: z.literal("unpublish"), reason: z.string().trim().min(3, "Write a reason the seller will read.").max(RESOLUTION_MAX) }).strict(),
]);
export type ReportAction = z.infer<typeof reportActionSchema>;

/** The open-report count at which a listing moves up. No threshold set means the count never changes the order. */
export const raisesPriority = (openCount: number, threshold: number | null): boolean => threshold !== null && openCount >= threshold;

export interface QueueReport {
  reason: ReportReason;
  createdAt: Date;
}

export interface GroupRank {
  urgent: boolean;
  raised: boolean;
  oldest: number;
}

/** What puts a listing where it is in the queue. */
export function rankGroup(open: readonly QueueReport[], threshold: number | null): GroupRank {
  return {
    urgent: open.some((r) => URGENT_REASONS.includes(r.reason)),
    raised: raisesPriority(open.length, threshold),
    oldest: open.reduce((min, r) => Math.min(min, r.createdAt.getTime()), Number.POSITIVE_INFINITY),
  };
}

/** Urgent reasons first, then listings at the threshold, then the longest wait. A count below the threshold changes nothing. */
export function compareRank(a: GroupRank, b: GroupRank): number {
  if (a.urgent !== b.urgent) return a.urgent ? -1 : 1;
  if (a.raised !== b.raised) return a.raised ? -1 : 1;
  return a.oldest - b.oldest;
}
