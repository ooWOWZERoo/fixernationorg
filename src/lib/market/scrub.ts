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

/** Blanks only the emails and secrets inside written text, so a reason that mentions one still says why. */
export function maskText(text: string): string {
  return text.replace(new RegExp(EMAIL_VALUE, "g"), REDACTED).replace(new RegExp(SECRET_VALUE, "g"), REDACTED);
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
