// Plain-language summary for the Billing page, built only from the membership
// row the page already loads. No thresholds are invented: the hero counts days
// to a real date from Stripe, and a note appears only for a status that needs
// the member to do something.

export interface BillingInput {
  status: string;
  currentPeriodEnd: string | null;
  trialEnd: string | null;
  cancelAtPeriodEnd: boolean;
  amount: number; // cents
  interval: string;
  now: string; // ISO time the page was loaded
}

export interface BillingHero {
  eyebrow: string;
  // Days until the date in `line`, or null when there is no date to count to.
  value: number | null;
  line: string;
}

export interface BillingNote {
  id: string;
  tone: "action" | "watch";
  text: string;
  // "portal" opens the Stripe billing portal; a string starting with "/" is a page.
  action: "portal" | string;
  actionLabel: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function daysUntil(iso: string, nowIso: string): number {
  return Math.max(0, Math.ceil((new Date(iso).getTime() - new Date(nowIso).getTime()) / DAY_MS));
}

export function intervalWord(interval: string): string {
  if (interval === "MONTHLY") return "month";
  if (interval === "ANNUAL") return "year";
  return interval.toLowerCase();
}

export function formatPrice(amount: number, interval: string): string {
  return `$${(amount / 100).toFixed(2)} / ${intervalWord(interval)}`;
}

export function billingHero(input: BillingInput, fmt: (iso: string) => string): BillingHero {
  const { status, currentPeriodEnd, trialEnd, cancelAtPeriodEnd, now } = input;

  if (status === "TRIALING" && trialEnd) {
    return {
      eyebrow: "Free trial ends in",
      value: daysUntil(trialEnd, now),
      line: `Your trial ends ${fmt(trialEnd)}. Your card won't be charged until then.`,
    };
  }
  if (cancelAtPeriodEnd && currentPeriodEnd) {
    return {
      eyebrow: "Membership ends in",
      value: daysUntil(currentPeriodEnd, now),
      line: `Your membership ends ${fmt(currentPeriodEnd)}. You can reactivate any time before then.`,
    };
  }
  if (status === "ACTIVE" && currentPeriodEnd) {
    return {
      eyebrow: "Next renewal in",
      value: daysUntil(currentPeriodEnd, now),
      line: `Renews ${fmt(currentPeriodEnd)} for ${formatPrice(input.amount, input.interval)}.`,
    };
  }
  if (status === "PAST_DUE") {
    return { eyebrow: "Payment past due", value: null, line: "Your last payment didn't go through." };
  }
  if (status === "CANCELED") {
    return { eyebrow: "Membership ended", value: null, line: "This membership is no longer active." };
  }
  if (status === "INCOMPLETE") {
    return { eyebrow: "Signup not finished", value: null, line: "The first payment hasn't gone through yet." };
  }
  return { eyebrow: "Membership", value: null, line: "" };
}

export const MAX_BILLING_NOTES = 3;

export function billingNotes(input: BillingInput): BillingNote[] {
  const out: BillingNote[] = [];

  if (input.status === "PAST_DUE") {
    out.push({
      id: "past-due",
      tone: "action",
      text: "Update your card to keep your membership.",
      action: "portal",
      actionLabel: "Update payment method",
    });
  }
  if (input.status === "INCOMPLETE") {
    out.push({
      id: "incomplete",
      tone: "watch",
      text: "Pick a plan again to finish signing up.",
      action: "/join",
      actionLabel: "See membership options",
    });
  }
  if (input.status === "CANCELED") {
    out.push({
      id: "canceled",
      tone: "watch",
      text: "You can start a new membership whenever you like.",
      action: "/join",
      actionLabel: "See membership options",
    });
  }

  return out.slice(0, MAX_BILLING_NOTES);
}
