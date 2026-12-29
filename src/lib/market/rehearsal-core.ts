// Rehearsal: checkout for a few named buyers and sellers before the launch gate is signed.
// Pure: no database. rehearsal.ts reads the lists and writes the audit rows.
import { isCheckoutEnabledFor, isRehearsalActiveFor, type MarketEnv, type MarketFlags } from "./flags-core";

export const REHEARSAL_LISTS = ["buyerEmails", "sellerIds"] as const;
export type RehearsalList = (typeof REHEARSAL_LISTS)[number];
export const rehearsalListKey = (list: RehearsalList): string => "market.rehearsal." + list;
export const MAX_REHEARSAL_ENTRIES = 5;
/** What everyone who isn't on the lists reads. It never says which list they're missing from. */
export const CHECKOUT_NOT_OPEN = "Checkout isn't open yet.";

const EMAIL = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>".]+$/;
const ID = /^[A-Za-z0-9_-]{1,100}$/;
export const normalizeEmail = (email: string): string => email.trim().toLowerCase();

export type ParsedList = { ok: true; values: string[] } | { ok: false; problem: string };

/** Checks a typed list. Blank lines are skipped and repeats are kept once. */
export function parseRehearsalList(list: RehearsalList, raw: readonly string[]): ParsedList {
  const emails = list === "buyerEmails";
  const values = [...new Set(raw.map((v) => (emails ? normalizeEmail(v) : v.trim())).filter((v) => v !== ""))];
  const bad = values.find((v) => v.length > 254 || !(emails ? EMAIL : ID).test(v));
  if (bad !== undefined) return { ok: false, problem: "\"" + bad.slice(0, 60) + "\" isn't " + (emails ? "an email address." : "a seller id.") };
  if (values.length > MAX_REHEARSAL_ENTRIES) return { ok: false, problem: "You can list up to " + MAX_REHEARSAL_ENTRIES + (emails ? " buyers." : " sellers.") };
  return { ok: true, values };
}

/** The saved list. Anything that can't be read, or wouldn't be accepted today, counts as empty, which lets nobody in. */
export function readRehearsalList(list: RehearsalList, stored: string | null | undefined): string[] {
  if (!stored) return [];
  try {
    const value: unknown = JSON.parse(stored);
    if (!Array.isArray(value) || !value.every((v): v is string => typeof v === "string")) return [];
    const parsed = parseRehearsalList(list, value);
    return parsed.ok ? parsed.values : [];
  } catch {
    return [];
  }
}

export interface RehearsalLists {
  buyerEmails: string[];
  sellerIds: string[];
}

export interface RehearsalBuyer {
  email: string | null;
  emailVerified: Date | null;
}

export type RehearsalRefusal = "checkout_closed" | "buyer_missing" | "email_not_verified" | "buyer_not_listed" | "seller_not_listed";
export type RehearsalDecision =
  | { allowed: true; rehearsal: boolean }
  | { allowed: false; reason: RehearsalRefusal };

/**
 * Whether this person can check out with these sellers. Leave `sellerIds` out to ask about the
 * buyer alone. An empty list of sellers is refused: there's nothing on it to allow.
 */
export function decideCheckout(a: { flags: MarketFlags; env: MarketEnv; lists: RehearsalLists; buyer: RehearsalBuyer | null; sellerIds?: readonly string[] }): RehearsalDecision {
  if (isCheckoutEnabledFor(a.flags, a.env)) return { allowed: true, rehearsal: false };
  const no = (reason: RehearsalRefusal): RehearsalDecision => ({ allowed: false, reason });
  if (!isRehearsalActiveFor(a.flags, a.env)) return no("checkout_closed");
  if (!a.buyer?.email) return no("buyer_missing");
  if (!a.lists.buyerEmails.includes(normalizeEmail(a.buyer.email))) return no("buyer_not_listed");
  if (!a.buyer.emailVerified) return no("email_not_verified");
  if (a.sellerIds && (a.sellerIds.length === 0 || a.sellerIds.some((id) => !a.lists.sellerIds.includes(id)))) return no("seller_not_listed");
  return { allowed: true, rehearsal: true };
}
