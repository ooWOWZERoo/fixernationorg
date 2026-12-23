// Who and what is never counted. Pure, so each rule can be tested directly.

/** Accounts used for testing are never counted. */
export function isTestAccountEmail(email: unknown): boolean {
  if (typeof email !== "string") return false;
  const e = email.toLowerCase();
  return e.endsWith("@fixernation-preview.test") || /^qa-[^@]+@fixernation\.org$/.test(e);
}

// ── Per-instance rate limit. Held in memory only, keyed by a hash that is not
// written anywhere, so no address is ever stored. Best effort by design: it
// blunts a flood on one server instance, it does not claim to stop one.
const buckets = new Map<string, { n: number; reset: number }>();
const RATE_LIMIT = 240; // requests per minute per client

export function rateLimited(key: string, now: number): boolean {
  const b = buckets.get(key);
  if (!b || now >= b.reset) {
    if (buckets.size > 5000) buckets.clear();
    buckets.set(key, { n: 1, reset: now + 60_000 });
    return false;
  }
  b.n += 1;
  return b.n > RATE_LIMIT;
}

