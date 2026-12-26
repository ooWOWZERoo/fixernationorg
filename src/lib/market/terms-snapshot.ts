// The terms saved with each order line. No database import.
import { createHash } from "crypto";
import { MarketRuleError } from "./errors";
import type { ResolvedTerms } from "./terms";

export interface TermsSnapshot extends ResolvedTerms {
  /** The seller agreement version the seller had accepted. */
  agreementVersion: number | null;
  /** Only on a booking: the deposit and the cancelling rules it was made under. */
  booking?: { depositBps: number; depositCents: number; cancelFreeHours: number; cancelPolicyNote: string | null };
}

export interface LineTerms {
  snapshot: TermsSnapshot;
  termsHash: string;
}

/** JSON with object keys in a fixed order. Postgres reorders jsonb keys, so a stored snapshot still gives the same text. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  if (value !== null && typeof value === "object") {
    const o = value as Record<string, unknown>;
    return "{" + Object.keys(o).sort().map((k) => JSON.stringify(k) + ":" + canonicalJson(o[k])).join(",") + "}";
  }
  const text = JSON.stringify(value);
  if (text === undefined || (typeof value === "number" && !Number.isFinite(value))) throw new TypeError("that value can't be written as JSON");
  return text;
}

export function hashTermsSnapshot(snapshot: unknown): string {
  return createHash("sha256").update(canonicalJson(snapshot), "utf8").digest("hex");
}

/** Terms entry already refuses seller-funded commission. A sale must never depend on that alone. */
export function buildLineTerms({ terms, sources }: ResolvedTerms, agreementVersion: number | null): LineTerms {
  if (terms.commissionFundedBy === "SELLER") {
    throw new MarketRuleError("terms_unsupported", "These terms have the seller paying commission, which isn't available yet.");
  }
  const snapshot: TermsSnapshot = { terms, sources, agreementVersion };
  return { snapshot, termsHash: hashTermsSnapshot(snapshot) };
}

/** The same terms with what was agreed for a booking, and a hash that covers it. */
export function withBookingTerms({ snapshot }: LineTerms, booking: NonNullable<TermsSnapshot["booking"]>): LineTerms {
  const full: TermsSnapshot = { ...snapshot, booking };
  return { snapshot: full, termsHash: hashTermsSnapshot(full) };
}
