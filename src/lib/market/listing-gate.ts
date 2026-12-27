// What a seller still has to do before a listing can go to review. Pure: no database.
// The submit API runs this on every submit, and moderation runs it again before an
// approval or a reinstatement, so the page and both servers give the same answer.
import { depositProblem, unpayableBalanceCents } from "./booking-core";
import { STRIPE_MIN_CHARGE_CENTS } from "./checkout-core";
import { missingCredentialMessage, type CredentialKind, type MissingDetail } from "./credential-rules";
import { formatCents } from "./terms-form";

export interface GoLiveInput {
  sellerStatus: string;
  agreement: "none_published" | "to_sign" | "new_version" | "signed";
  connect: "not_started" | "details_needed" | "in_review" | "ready";
  /** A simulated Stripe account on a site that no longer simulates can't be paid. */
  accountUnusable: boolean;
  categoryActive: boolean;
  type: "GOODS_PHYSICAL" | "GOODS_DIGITAL" | "SERVICE";
  priceCents: number;
  /** Null when the listing has no booking details yet. */
  depositBps: number | null;
  territoryCount: number;
  /** Pictures only; videos don't count. */
  imageCount: number;
  hasShippingProfile: boolean;
  /** Only when a listing is sent for review: goods need the seller's own return terms. Left out for one that's already been through. */
  returnTermsMissing?: boolean;
  /** Credentials the listing's category asks for that the seller can't show (M5f). Left out means none. */
  missingCredentials?: readonly CredentialKind[];
  /** Which states have no license, and which kinds can't be sent yet. */
  missingDetail?: MissingDetail;
}

/** Why a service with this price and deposit can't be booked, in words for the seller. Null when it can. The same rule as at booking. */
export function depositMessage(priceCents: number, depositBps: number | null): string | null {
  if (depositBps === null || !Number.isInteger(depositBps) || depositBps < 0 || depositBps > 10_000) return "Set the deposit. It has to be more than 0%, and 100% at most.";
  const problem = depositProblem(priceCents, depositBps);
  if (problem === null) return null;
  if (priceCents < STRIPE_MIN_CHARGE_CENTS) return "Card payments start at $0.50, so set a price of at least that much.";
  if (problem !== "balance_too_small") return "Set a deposit of at least 50 cents, or ask for the full price up front.";
  return "The deposit leaves " + formatCents(unpayableBalanceCents(priceCents, depositBps) ?? 0) + " to pay later, and card payments start at $0.50. Ask for the full price up front, or change the price or deposit so at least $0.50 is left.";
}

/** Plain-language reasons the listing can't be submitted yet. Empty means it can. */
export function goLiveProblems(i: GoLiveInput): string[] {
  const out: string[] = [];
  if (i.sellerStatus !== "ACTIVE") out.push("Your seller account needs to be active.");
  if (i.agreement === "none_published") out.push("The seller agreement isn't published yet.");
  else if (i.agreement === "to_sign") out.push("Sign the seller agreement.");
  else if (i.agreement === "new_version") out.push("Sign the new version of the seller agreement.");
  if (i.connect !== "ready") out.push("Finish Stripe setup so you can be paid.");
  else if (i.accountUnusable) out.push("Your Stripe account was a simulated one. Set up a real account.");
  if (!i.categoryActive) out.push("Pick a category that's still open.");
  if (i.missingCredentials && i.missingCredentials.length > 0) out.push(missingCredentialMessage(i.missingCredentials, i.missingDetail));
  if (i.type === "GOODS_PHYSICAL") {
    if (i.imageCount < 1) out.push("Add at least one picture of the item.");
    if (!i.hasShippingProfile) out.push("Choose a shipping profile so buyers know what shipping costs.");
  }
  if (i.type !== "SERVICE" && i.returnTermsMissing) out.push("Set your return terms. Say if you take returns, and if you do, for how long and who pays to send the item back.");
  if (i.type === "SERVICE") {
    const deposit = depositMessage(i.priceCents, i.depositBps);
    if (deposit) out.push(deposit);
    if (i.territoryCount < 1) out.push("Add at least one place where you offer the service.");
  }
  return out;
}
