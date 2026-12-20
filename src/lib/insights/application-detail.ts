// Summary strip rules for the admin application detail page. Pure: values in, sentences out.
import { daysSince } from "@/lib/admin-stats";

export interface NextStep {
  text: string;
  // action = the ball is with us, watch = waiting on someone else, neutral = nothing to do.
  tone: "action" | "watch" | "neutral";
}

export function applicationNextStep(status: string, markedSpam: boolean): NextStep {
  if (markedSpam) {
    return { text: "Marked as spam. Nothing to do unless this was a mistake.", tone: "neutral" };
  }
  switch (status) {
    case "DRAFT":
      return { text: "The applicant has not submitted yet. Nothing to do.", tone: "neutral" };
    case "PENDING":
    case "SUBMITTED":
      return { text: "Review the application.", tone: "action" };
    case "RESUBMITTED":
      return { text: "Review what the applicant changed.", tone: "action" };
    case "UNDER_REVIEW":
      return { text: "Finish the review and record a decision.", tone: "action" };
    case "ADDITIONAL_INFO_REQUIRED":
      return { text: "Waiting on the applicant. Follow up if they have gone quiet.", tone: "watch" };
    case "CONDITIONALLY_ACCEPTED":
      return { text: "Check the conditions are met, then accept or decline.", tone: "action" };
    case "ACCEPTED_ONBOARDING_REQUIRED":
      return { text: "Start onboarding: territory, pricing and payment.", tone: "action" };
    case "ONBOARDING_IN_PROGRESS":
      return { text: "Work through the onboarding checklist.", tone: "action" };
    case "TERRITORY_PENDING":
      return { text: "Assign a territory.", tone: "action" };
    case "PAYMENT_PENDING":
      return { text: "Waiting on payment. Send a reminder if it has been a while.", tone: "watch" };
    case "PAYMENT_FAILED":
      return { text: "The payment failed. Contact the applicant so they can try again.", tone: "action" };
    case "ACTIVE":
    case "APPROVED":
      return { text: "Approved and in place. Nothing to do.", tone: "neutral" };
    case "DECLINED":
    case "REJECTED":
    case "WITHDRAWN":
    case "EXPIRED":
      return { text: "Closed. Nothing to do.", tone: "neutral" };
    default:
      return { text: "Check the status and decide the next step.", tone: "watch" };
  }
}

interface StageEvent {
  type: string;
  createdAt: string;
}

// When the application entered its current status: the latest status-change event, else when it was
// submitted, else when it was created. Events are newest first.
export function stageStartedAt(events: StageEvent[], submittedAt: string | null, createdAt: string): string {
  const change = events.find((e) => e.type === "STATUS_CHANGED");
  return change?.createdAt ?? submittedAt ?? createdAt;
}

export function applicationDays(startedAt: string, submittedAt: string | null, now: number = Date.now()) {
  return { inStage: daysSince(startedAt, now), sinceSubmitted: daysSince(submittedAt, now) };
}
