// Seller credentials (license and insurance): who counts as verified, when a badge shows, and how it is worded.
// Pure: it reads the rows it is given and the clock it is given, so every edge can be unit tested.
//
// An expiry is a calendar day (stored as that day at 00:00 UTC). A credential is good through the whole of that
// day in the seller's own time zone, and it is judged again every time it is read, so a missed daily job can
// never leave a stale badge on the page.
import { z } from "zod";
import { normalizeStateAbbr } from "../us-states";

export const CREDENTIAL_KINDS = ["LICENSE", "INSURANCE"] as const;
export type CredentialKind = (typeof CREDENTIAL_KINDS)[number];
export type CredentialStatus = "SUBMITTED" | "VERIFIED" | "REJECTED" | "EXPIRED" | "REVOKED";

export const KIND_LABEL: Record<CredentialKind, string> = { LICENSE: "License", INSURANCE: "Insurance" };
export const DEFAULT_TIMEZONE = "America/New_York";
/** Days before expiry that a seller hears about it, furthest first. */
export const WARN_DAYS = [30, 7] as const;

export interface CredentialLike {
  kind: CredentialKind;
  status: CredentialStatus;
  jurisdiction: string | null;
  expiresAt: Date | null;
  verifiedAt: Date | null;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A state as its two-letter code: "tx", "Texas" and "N.Y." all work. Null for anything that isn't a state. */
export const readState = (value: string | null | undefined): string | null => normalizeStateAbbr((value ?? "").replace(/\./g, "").replace(/\s+/g, " "));

export function safeZone(tz: string | null | undefined): string {
  if (!tz) return DEFAULT_TIMEZONE;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return DEFAULT_TIMEZONE;
  }
}

/** The calendar day an instant falls on in a time zone, as YYYY-MM-DD. */
export function localDay(at: Date, tz: string): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: safeZone(tz), year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(at);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return get("year") + "-" + get("month") + "-" + get("day");
}

/** "12 Jan 2027", for the day an instant falls on in a time zone. */
export function formatDay(at: Date, tz: string): string {
  const [y, m, d] = localDay(at, tz).split("-").map(Number);
  return d + " " + MONTHS[m - 1] + " " + y;
}

/** A stored expiry as its calendar day. */
export const expiryDay = (expiresAt: Date): string => expiresAt.toISOString().slice(0, 10);

/** Reads YYYY-MM-DD as a real calendar day, or null. */
export function parseDay(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const at = new Date(value + "T00:00:00.000Z");
  return Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== value ? null : at;
}

const dayNumber = (day: string): number => Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10))) / 86_400_000;

/** Whole days from today (in the seller's zone) to the expiry day. Zero on the last good day, negative once it has passed. */
export function daysUntilExpiry(expiresAt: Date, now: Date, tz: string): number {
  return dayNumber(expiryDay(expiresAt)) - dayNumber(localDay(now, tz));
}

export const isExpired = (c: Pick<CredentialLike, "expiresAt">, now: Date, tz: string): boolean => c.expiresAt !== null && daysUntilExpiry(c.expiresAt, now, tz) < 0;

/**
 * Verified, checked, not revoked and not past its day. A verified row with no expiry or no check date can't
 * exist (the database refuses it), and is treated as not current if one ever did.
 */
export function isCurrent(c: CredentialLike, now: Date, tz: string): boolean {
  return c.status === "VERIFIED" && c.verifiedAt !== null && c.expiresAt !== null && !isExpired(c, now, tz);
}

/** What to show for a row: a verified one that has run out reads as expired even before the daily job marks it. */
export function effectiveStatus(c: CredentialLike, now: Date, tz: string): CredentialStatus {
  return c.status === "VERIFIED" && !isCurrent(c, now, tz) ? "EXPIRED" : c.status;
}

// ---- categories that need a credential ------------------------------------

/** The kinds a category asks for. Anything unreadable asks for nothing; the only writer validates first. */
export function parseRequirement(raw: unknown): CredentialKind[] {
  if (!raw || typeof raw !== "object" || !Array.isArray((raw as { kinds?: unknown }).kinds)) return [];
  const kinds = (raw as { kinds: unknown[] }).kinds;
  return CREDENTIAL_KINDS.filter((k) => kinds.includes(k));
}

/** What is stored on the category. No kinds means no requirement, stored as null. */
export const requirementJson = (kinds: readonly CredentialKind[]): { kinds: CredentialKind[] } | null => {
  const picked = CREDENTIAL_KINDS.filter((k) => kinds.includes(k));
  return picked.length === 0 ? null : { kinds: picked };
};

/** Everything a listing in this category needs: what the category asks for, plus what the one above it asks for. */
export const effectiveRequirement = (category: { requiresCredential: unknown; parent?: { requiresCredential: unknown } | null }): CredentialKind[] => {
  const asked = [...parseRequirement(category.requiresCredential), ...parseRequirement(category.parent?.requiresCredential)];
  return CREDENTIAL_KINDS.filter((k) => asked.includes(k));
};

export interface SellerCredentials {
  timezone: string;
  credentials: CredentialLike[];
}

/**
 * Where a license has to count. Leave both out only when no place is involved. A state that is passed but can't be
 * read (null, blank, a typo, a region) is never covered: it doesn't mean "any state".
 */
export interface StateScope {
  state?: string | null;
  /** Every one of these needs its own license. */
  states?: readonly (string | null | undefined)[];
}

/** The states asked about that no current license covers. Null stands for a state we couldn't read. */
export function uncoveredLicenseStates(seller: SellerCredentials, now: Date, scope: StateScope): (string | null)[] {
  const tz = safeZone(seller.timezone);
  const asked = new Set([...("state" in scope ? [scope.state] : []), ...(scope.states ?? [])].map(readState));
  const held = new Set(seller.credentials.filter((c) => c.kind === "LICENSE" && isCurrent(c, now, tz)).map((c) => readState(c.jurisdiction)));
  return [...asked].filter((s) => s === null || !held.has(s));
}

/** The required kinds this seller can't show a current credential for. A license counts only in its own state; insurance has no state rule. */
export function missingCredentialKinds(seller: SellerCredentials, category: { requiresCredential: unknown; parent?: { requiresCredential: unknown } | null }, now: Date, opts: StateScope = {}): CredentialKind[] {
  const tz = safeZone(seller.timezone);
  return effectiveRequirement(category).filter(
    (kind) => !seller.credentials.some((c) => c.kind === kind && isCurrent(c, now, tz)) || (kind === "LICENSE" && uncoveredLicenseStates(seller, now, opts).length > 0),
  );
}

/** True when the seller shows a current credential for everything the category asks for. A category that asks for nothing is always true. */
export const hasValidCredential = (seller: SellerCredentials, category: { requiresCredential: unknown; parent?: { requiresCredential: unknown } | null }, now: Date, opts: StateScope = {}): boolean =>
  missingCredentialKinds(seller, category, now, opts).length === 0;

export const CHECKING_CLOSED = "The site owner hasn't opened credential checking yet, so you can't send a license or insurance for now.";

export interface MissingDetail {
  /** From uncoveredLicenseStates, when a license is missing. */
  states?: readonly (string | null)[];
  /** The missing kinds nobody can send yet, because the owner hasn't opened them. */
  closedKinds?: readonly CredentialKind[];
}

/** What a seller reads when a category needs a credential they don't have. */
export function missingCredentialMessage(missing: readonly CredentialKind[], detail: MissingDetail = {}): string {
  const name = (kinds: readonly CredentialKind[]) => kinds.map((k) => KIND_LABEL[k].toLowerCase()).join(" and ");
  const needs = "This category needs a checked " + name(missing) + " on file";
  const closed = missing.filter((k) => detail.closedKinds?.includes(k));
  if (closed.length > 0) return needs + ", but the site owner hasn't opened " + name(closed) + " checks yet. You can't list here until that's open.";
  const out = [needs + ". Send yours under Credentials and we'll check it, then you can list here."];
  const states = missing.includes("LICENSE") ? detail.states ?? [] : [];
  const named = states.filter((s): s is string => s !== null).sort();
  if (named.length > 0) out.push("You need a license for each state you offer this in. Still missing: " + named.join(", ") + ".");
  if (states.includes(null)) out.push("One of your places doesn't say which state it's in, so we can't match a license to it. Remove that place or contact us.");
  return out.join(" ");
}

// ---- badges ----------------------------------------------------------------

export interface Badge {
  kind: CredentialKind;
  /** For example "License checked 12 Jan 2027, TX". */
  text: string;
  /** Set when the badge doesn't cover everything the page offers. */
  note: string | null;
}

export interface BadgeOptions {
  /** The kinds the owner allows (policy badges.types). Nothing shows for any other kind. */
  allowedKinds: readonly CredentialKind[];
  /** For a listing: the states it is offered in. Leave out on the seller page, which shows every current license with its own state. */
  listing?: { states: readonly string[]; unknownAreas: number };
}

/**
 * The badges to show: current records only, newest check first, one per kind (one per state for a license). The
 * words say what was checked and when, and never claim more than that.
 */
export function buildBadges(credentials: readonly CredentialLike[], now: Date, tz: string, opts: BadgeOptions): Badge[] {
  const zone = safeZone(tz);
  const states = new Set((opts.listing?.states ?? []).map((s) => readState(s)).filter((s): s is string => s !== null));
  const current = credentials
    .filter((c) => opts.allowedKinds.includes(c.kind) && isCurrent(c, now, zone))
    .sort((a, b) => (b.verifiedAt as Date).getTime() - (a.verifiedAt as Date).getTime());
  const seen = new Set<string>();
  const badges: Badge[] = [];
  for (const c of current) {
    const state = c.kind === "LICENSE" ? readState(c.jurisdiction) : null;
    const key = c.kind + ":" + (state ?? "");
    if (seen.has(key)) continue;
    if (c.kind === "LICENSE") {
      // A license with no state can't be shown: nobody could tell where it applies.
      if (state === null) continue;
      if (opts.listing && states.size > 0 && !states.has(state)) continue;
    }
    seen.add(key);
    let note: string | null = null;
    if (c.kind === "LICENSE" && opts.listing) {
      const outside = [...states].some((s) => s !== state) || opts.listing.unknownAreas > 0;
      if (outside) note = "This license check applies in " + state + " only. The service is also offered outside " + state + ", where it doesn't apply.";
    }
    badges.push({ kind: c.kind, text: KIND_LABEL[c.kind] + " checked " + formatDay(c.verifiedAt as Date, zone) + (state ? ", " + state : ""), note });
  }
  return badges.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "LICENSE" ? -1 : 1));
}

// ---- expiry reminders -------------------------------------------------------

/** Which reminder to send now: 7 once a week or less is left, 30 once a month or less is left. Each goes out once. */
export function reminderDue(c: CredentialLike & { expiryWarned30At: Date | null; expiryWarned7At: Date | null }, now: Date, tz: string): 30 | 7 | null {
  if (c.status !== "VERIFIED" || c.expiresAt === null) return null;
  const days = daysUntilExpiry(c.expiresAt, now, tz);
  if (days < 0) return null;
  if (days <= 7) return c.expiryWarned7At === null ? 7 : null;
  if (days <= 30) return c.expiryWarned30At === null ? 30 : null;
  return null;
}

/** True when the seller already has a current record of the same kind and state that runs out later, so this one ending changes nothing. */
export const isReplaced = (c: CredentialLike, others: readonly CredentialLike[], now: Date, tz: string): boolean =>
  others.some((o) => o.kind === c.kind && readState(o.jurisdiction) === readState(c.jurisdiction) && isCurrent(o, now, tz) && c.expiresAt !== null && (o.expiresAt as Date) > c.expiresAt);

// ---- what a seller or admin may send -----------------------------------------

export const ISSUER_MAX = 120;
export const NOTE_MAX = 1000;
/** Six digits in a row, even when they're split up with spaces, dots or dashes. */
const hasLongNumber = (v: string) => /\d{6,}/.test(v.replace(/[\s.\p{Pd}]/gu, ""));

const issuer = z
  .string()
  .trim()
  .min(2, "Enter who issued it, like the state board or the insurance company.")
  .max(ISSUER_MAX, "Keep the name to " + ISSUER_MAX + " characters.")
  .refine((v) => !hasLongNumber(v), "Leave the full number out of this box. Add only the last four characters below.");

const day = z.string().refine((v) => parseDay(v) !== null, "Enter the date like 2027-01-31.");

export const credentialInputSchema = z
  .object({
    kind: z.enum(CREDENTIAL_KINDS),
    issuer,
    referenceLast4: z
      .string()
      .trim()
      .max(4, "Enter only the last four characters of the number. We never keep the whole number.")
      .regex(/^[A-Za-z0-9]*$/, "Use letters and numbers only.")
      .optional(),
    jurisdiction: z.string().trim().max(40).optional(),
    expiresOn: day.optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.kind === "LICENSE" && readState(v.jurisdiction ?? null) === null) {
      ctx.addIssue({ code: "custom", path: ["jurisdiction"], message: "Choose the state the license is for. A license counts only in its own state." });
    }
  });
export type CredentialInput = z.infer<typeof credentialInputSchema>;

/** The row to save for what a seller sent: a state only for a license, and nothing blank. */
export function normalizeCredentialInput(v: CredentialInput): { kind: CredentialKind; issuer: string; referenceLast4: string | null; jurisdiction: string | null; expiresOn: string | null } {
  return {
    kind: v.kind,
    issuer: v.issuer,
    referenceLast4: v.referenceLast4 ? v.referenceLast4 : null,
    jurisdiction: v.kind === "LICENSE" ? readState(v.jurisdiction ?? null) : null,
    expiresOn: v.expiresOn ?? null,
  };
}

const checked = (what: string, max = NOTE_MAX) => z.string().trim().min(3, "Write " + what + ".").max(max, "Keep it to " + max + " characters.");

export const credentialDecisionSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("verify"),
      checkedSource: checked("where you checked it, like the state board's lookup page", 500),
      checkedNote: checked("what you saw there"),
      expiresOn: day,
    })
    .strict(),
  z.object({ action: z.literal("reject"), note: checked("why it can't be verified") }).strict(),
  z.object({ action: z.literal("revoke"), note: checked("why the badge is coming off") }).strict(),
]);
export type CredentialDecision = z.infer<typeof credentialDecisionSchema>;

/** A date the admin sets has to be today or later in the seller's zone. Returns what to tell them, or null. */
export function expiryProblem(expiresOn: string, now: Date, tz: string): string | null {
  const at = parseDay(expiresOn);
  if (!at) return "Enter the date like 2027-01-31.";
  return daysUntilExpiry(at, now, tz) < 0 ? "That date has already passed." : null;
}
