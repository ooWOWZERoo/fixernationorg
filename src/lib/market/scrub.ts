// Audit metadata scrubber for Fixer Market. Pure: no imports.
// Metadata may name things by id and count them, but never carries personal
// details, addresses, tokens or secrets.

// Long fragments are matched anywhere in the key; short ones only as whole words
// so that "capacity" or "discard" are not mistaken for "city" or "card".
const BLOCKED_FRAGMENTS = ["email", "password", "passwd", "secret", "token", "address", "authorization", "cookie", "routing", "accountnumber"];
const BLOCKED_WORDS = new Set(["name", "firstname", "lastname", "phone", "phonenumber", "zipcode", "mobile", "street", "line1", "line2", "postal", "zip", "city", "ssn", "dob", "birth", "card", "iban", "ip", "pan", "cvc", "cvv"]);

function isBlockedKey(key: string): boolean {
  const lower = key.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (BLOCKED_FRAGMENTS.some((f) => lower.includes(f))) return true;
  const words = key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/);
  return BLOCKED_WORDS.has(lower) || words.some((w) => BLOCKED_WORDS.has(w));
}
const SECRET_VALUE = /\b(?:sk|rk|pk|whsec)_(?:test_|live_)?[A-Za-z0-9]{8,}/;
const EMAIL_VALUE = /[^\s@]+@[^\s@]+\.[^\s@]+/;
const MAX_DEPTH = 4;
const MAX_STRING = 500;
const MAX_ITEMS = 50;
export const REDACTED = "[redacted]";

const STREET_TYPES = "street|str|st|avenue|ave|road|rd|drive|dr|lane|ln|boulevard|blvd|court|ct|circle|cir|place|pl|terrace|ter|parkway|pkwy|highway|hwy|route|rte|trail|trl|square|sq|way|pike|alley|loop";
// Words that show a number is counting something, as in "5 days on the way".
const NOT_STREET = "the|a|an|of|on|in|at|to|for|by|and|or|but|was|were|is|are|with|from|times?|days?|hours?|weeks?|months?|minutes?|items?|orders?|units?|buyers?|sellers?|people|photos?|pictures?";
const UNIT = "(?:,?\\s*(?:(?:apt|apartment|unit|suite|ste|floor|fl)\\b\\.?|#)\\s*[\\w-]{1,10})?";
const TOWN = "(?:,?\\s+[a-z][a-z .'-]{1,30},?\\s+[a-z]{2}\\.?\\s+\\d{5}(?:-\\d{4})?)?";
const STREET_VALUE = new RegExp("(?<![\\w.$-])\\d{1,6}[a-z]?(?:-\\d{1,4})?\\s+(?:(?!(?:" + NOT_STREET + ")\\b)[a-z0-9.'\u2019-]{1,20}\\s+){1,4}?(?:" + STREET_TYPES + ")\\b\\.?" + UNIT + TOWN, "gi");
const PO_BOX_VALUE = new RegExp("\\bp\\.?\\s?o\\.?\\s?box\\s+\\d{1,8}\\b" + TOWN, "gi");
// Ids and tracking numbers are longer, or have letters or underscores around them. Dates are grouped differently.
const PHONE_VALUES = [
  /(?<![\w.$-])\+\d(?:[ ().-]{0,2}\d){7,14}(?![\w-])/g,
  /(?<![\w.$+-])(?:1[ .-]?)?(?:\(\d{3}\)\s?|\d{3}[ .-]?)\d{3}[ .-]?\d{4}(?![\w-])/g,
  /(?<![\w.$-])\d{3}[.-]\d{4}(?![\w-])/g,
];

/** Blanks only the emails and secrets. For text that is a reference of its own, where a long number is the point. */
export function maskReference(text: string): string {
  return text.replace(new RegExp(EMAIL_VALUE, "g"), REDACTED).replace(new RegExp(SECRET_VALUE, "g"), REDACTED);
}

/**
 * Blanks the emails, secrets, phone numbers and street addresses inside written text, so a reason that mentions one
 * still says why. Patterns can't catch every address: text that's kept on a row of its own doesn't go in the audit log.
 */
export function maskText(text: string): string {
  const masked = [STREET_VALUE, PO_BOX_VALUE, ...PHONE_VALUES].reduce((t, pattern) => t.replace(pattern, REDACTED), maskReference(text));
  return masked.length > MAX_STRING ? masked.slice(0, MAX_STRING) : masked;
}

function scrubValue(value: unknown, depth: number): unknown {
  if (value === null || typeof value === "boolean" || typeof value === "number") return value;
  if (typeof value === "string") {
    if (SECRET_VALUE.test(value) || EMAIL_VALUE.test(value)) return REDACTED;
    return value.length > MAX_STRING ? value.slice(0, MAX_STRING) : value;
  }
  if (value instanceof Date) return value.toISOString();
  if (depth >= MAX_DEPTH) return REDACTED;
  if (Array.isArray(value)) return value.slice(0, MAX_ITEMS).map((v) => scrubValue(v, depth + 1));
  if (typeof value === "object") return scrubMetadata(value as Record<string, unknown>, depth + 1);
  return undefined;
}

export function scrubMetadata(meta: Record<string, unknown>, depth = 0): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(meta).slice(0, MAX_ITEMS)) {
    if (isBlockedKey(k)) {
      out[k] = REDACTED;
      continue;
    }
    const cleaned = scrubValue(v, depth);
    if (cleaned !== undefined) out[k] = cleaned;
  }
  return out;
}
