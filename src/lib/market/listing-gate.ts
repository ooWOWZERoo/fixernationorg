// What a seller still has to do before a listing can go to review. Pure: no imports.
// The submit API runs this on every submit, and moderation runs it again before an
// approval or a reinstatement, so the page and both servers give the same answer.
import { missingCredentialMessage, type CredentialKind, type MissingDetail } from "./credential-rules";

export interface GoLiveInput {
  sellerStatus: string;
  agreement: "none_published" | "to_sign" | "new_version" | "signed";
  connect: "not_started" | "details_needed" | "in_review" | "ready";
  /** A simulated Stripe account on a site that no longer simulates can't be paid. */
  accountUnusable: boolean;
  categoryActive: boolean;
  type: "GOODS_PHYSICAL" | "GOODS_DIGITAL" | "SERVICE";
  /** Null when the listing has no booking details yet. */
  depositBps: number | null;
  territoryCount: number;
  /** Pictures only; videos don't count. */
  imageCount: number;
  hasShippingProfile: boolean;
  /** Credentials the listing's category asks for that the seller can't show (M5f). Left out means none. */
  missingCredentials?: readonly CredentialKind[];
  /** Which states have no license, and which kinds can't be sent yet. */
  missingDetail?: MissingDetail;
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
  if (i.type === "SERVICE") {
    if (i.depositBps === null || !Number.isInteger(i.depositBps) || i.depositBps < 0 || i.depositBps > 10_000) out.push("Set the deposit, from 0% to 100%.");
    if (i.territoryCount < 1) out.push("Add at least one place where you offer the service.");
  }
  return out;
}
