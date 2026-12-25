// The seller onboarding checklist, worked out from stored fields. The seller
// page and the admin page both use this, so they never disagree. Pure: type
// imports only.
import type { AgreementState, ConnectState } from "./onboarding";
import type { SellerRoleName, SellerStatusName } from "./seller-rules";

export interface ChecklistInput {
  status: SellerStatusName;
  agreement: AgreementState;
  connect: ConnectState;
  /** A simulated Stripe account on a site that no longer simulates can't be paid. */
  accountUnusable: boolean;
  listings: {
    total: number;
    inReview: number;
    rejected: number;
    /** Approved now, or published at some point. Editing a listing later doesn't undo the step. */
    everApproved: number;
  };
}

export type StepKey = "agreement" | "stripe" | "listing_created" | "listing_approved";
export type StepCode =
  | "done"
  | "sign" | "sign_new" | "not_published"
  | "stripe_start" | "stripe_continue" | "stripe_review" | "stripe_replace"
  | "account_draft" | "account_suspended" | "account_closed" | "create_listing"
  | "no_listing" | "submit_listing" | "fix_listing" | "listing_review";

export interface ChecklistStep {
  key: StepKey;
  code: StepCode;
  done: boolean;
}

export const STEP_TITLES: Record<StepKey, string> = {
  agreement: "Agreement signed",
  stripe: "Stripe payouts set up",
  listing_created: "First listing created",
  listing_approved: "First listing approved",
};

function agreementCode(i: ChecklistInput): StepCode {
  return ({ signed: "done", to_sign: "sign", new_version: "sign_new", none_published: "not_published" } as const)[i.agreement];
}

function stripeCode(i: ChecklistInput): StepCode {
  if (i.accountUnusable) return "stripe_replace";
  return ({ ready: "done", not_started: "stripe_start", details_needed: "stripe_continue", in_review: "stripe_review" } as const)[i.connect];
}

function createdCode(i: ChecklistInput): StepCode {
  if (i.listings.total > 0) return "done";
  return ({ ACTIVE: "create_listing", DRAFT: "account_draft", SUSPENDED: "account_suspended", CLOSED: "account_closed" } as const)[i.status];
}

function approvedCode({ listings: l }: ChecklistInput): StepCode {
  if (l.everApproved > 0) return "done";
  if (l.total === 0) return "no_listing";
  if (l.inReview > 0) return "listing_review";
  return l.rejected > 0 ? "fix_listing" : "submit_listing";
}

export function sellerChecklist(i: ChecklistInput): ChecklistStep[] {
  const codes: [StepKey, StepCode][] = [
    ["agreement", agreementCode(i)],
    ["stripe", stripeCode(i)],
    ["listing_created", createdCode(i)],
    ["listing_approved", approvedCode(i)],
  ];
  return codes.map(([key, code]) => ({ key, code, done: code === "done" }));
}

/** The first step still open, or null when all are done. */
export function nextStep(steps: ChecklistStep[]): ChecklistStep | null {
  return steps.find((s) => !s.done) ?? null;
}

/** Steps where the seller has nothing to do until someone else acts. */
const WAITING: StepCode[] = ["not_published", "stripe_review", "account_draft", "account_suspended", "account_closed", "no_listing", "listing_review"];
export const isWaiting = (code: StepCode): boolean => WAITING.includes(code);

const TEXT: Record<Exclude<StepCode, "done">, { chip: string; seller: string; admin: string }> = {
  sign: { chip: "To do", seller: "Read it through, then sign with your full name.", admin: "The owner hasn't signed the seller agreement." },
  sign_new: { chip: "To do", seller: "We've published a new version since you signed. Please read it and sign again.", admin: "The owner signed an older version and needs to sign the current one." },
  not_published: { chip: "Waiting on us", seller: "The agreement isn't published yet. There's nothing to sign until it is.", admin: "No seller agreement is published, so there's nothing to sign. A Super Admin can publish one under Agreements." },
  stripe_start: { chip: "To do", seller: "We pay sellers through Stripe. Your bank and ID details go straight to Stripe, and we never see them.", admin: "The owner hasn't started Stripe setup." },
  stripe_continue: { chip: "To do", seller: "Stripe still needs a few details before it can pay you.", admin: "The owner started Stripe setup, and Stripe still needs more from them." },
  stripe_review: { chip: "Waiting on Stripe", seller: "Stripe has your details and is checking them. Come back later and check again.", admin: "Stripe has the details and is checking them." },
  stripe_replace: { chip: "To do", seller: "The Stripe account here was a pretend one for testing. You need a real one before you can be paid.", admin: "This seller has a simulated Stripe account and simulated mode is off. The owner needs to set up a real one." },
  account_draft: { chip: "Waiting on us", seller: "We need to approve your seller account before you can add listings.", admin: "Waiting on you. The seller can't add listings until you make this account active." },
  account_suspended: { chip: "On hold", seller: "Your account is suspended, so you can't add listings right now.", admin: "The account is suspended, so the seller can't add listings." },
  account_closed: { chip: "Closed", seller: "This account is closed, so you can't add listings.", admin: "The account is closed." },
  create_listing: { chip: "To do", seller: "Add something you sell. You can save it as a draft and finish it later.", admin: "The account is active, but the seller hasn't added a listing." },
  no_listing: { chip: "Not yet", seller: "Once you've added a listing, send it to us for review.", admin: "There's no listing to review yet." },
  submit_listing: { chip: "To do", seller: "Your listing is saved, but we can't see it until you send it for review.", admin: "There's a listing, but the seller hasn't sent it for review." },
  fix_listing: { chip: "To do", seller: "We sent a listing back with a note. Make the change and send it again.", admin: "A listing was sent back, and the seller hasn't sent it again." },
  listing_review: { chip: "Waiting on us", seller: "Your listing is with us, waiting for its review.", admin: "Waiting on an admin. A listing is ready to review." },
};

const DONE: Record<StepKey, { seller: string; admin: string }> = {
  agreement: { seller: "You're signed up to the current version.", admin: "The current version is signed." },
  stripe: { seller: "Stripe has what it needs to pay you.", admin: "Stripe can pay this seller." },
  listing_created: { seller: "You've added your first listing.", admin: "The seller has added a listing." },
  listing_approved: { seller: "Your first listing has been approved.", admin: "At least one listing has been approved." },
};

export function stepText(step: ChecklistStep, reader: "seller" | "admin"): string {
  return step.code === "done" ? DONE[step.key][reader] : TEXT[step.code][reader];
}

export function stepChip(step: ChecklistStep): string {
  return step.code === "done" ? "Done" : TEXT[step.code].chip;
}

export type StepAction = { kind: "link"; path: string; label: string } | { kind: "stripe"; label: string };

/**
 * What this person can press for a step. Null when there is nothing to press:
 * the account is suspended or closed, it's someone else's turn, or their role
 * doesn't allow it. The APIs make their own checks.
 */
export function stepAction(step: ChecklistStep, who: { status: SellerStatusName; role: SellerRoleName }): StepAction | null {
  if (who.status !== "DRAFT" && who.status !== "ACTIVE") return null;
  const owner = who.role === "OWNER";
  const canEdit = who.role !== "STAFF";
  const listings = (label: string): StepAction | null => (who.status === "ACTIVE" ? { kind: "link", path: "/account/seller/listings", label } : null);
  switch (step.code) {
    case "sign":
    case "sign_new":
      return { kind: "link", path: "/account/seller/agreement", label: owner ? "Read and sign" : "Read the agreement" };
    case "stripe_start":
    case "stripe_replace":
      return owner ? { kind: "stripe", label: "Set up Stripe" } : null;
    case "stripe_continue":
      return owner ? { kind: "stripe", label: "Continue on Stripe" } : null;
    case "create_listing":
      return canEdit ? { kind: "link", path: "/account/seller/listings/new", label: "Create a listing" } : null;
    case "submit_listing":
      return canEdit ? listings("Send it for review") : listings("See your listings");
    case "fix_listing":
      return canEdit ? listings("See what to change") : listings("See your listings");
    case "listing_review":
      return listings("See your listings");
    case "done":
      if (step.key === "agreement") return { kind: "link", path: "/account/seller/agreement", label: "Read the agreement" };
      return step.key === "listing_created" || step.key === "listing_approved" ? listings("See your listings") : null;
    default:
      return null;
  }
}

/** Who has to act when the person reading can't. */
export function roleNote(step: ChecklistStep, role: SellerRoleName): string | null {
  if (role !== "OWNER" && (step.code === "sign" || step.code === "sign_new")) return "The shop's owner needs to sign this.";
  if (role !== "OWNER" && step.key === "stripe" && !step.done && step.code !== "stripe_review") return "Only the shop's owner can set up Stripe.";
  if (role === "STAFF" && (step.code === "create_listing" || step.code === "submit_listing" || step.code === "fix_listing")) return "An owner or manager needs to do this.";
  return null;
}
