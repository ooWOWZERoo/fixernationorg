// Money math for Fixer Market. Pure: no imports, so it can be unit tested by
// transpiling this one file. All amounts are integer cents, all rates are
// integer basis points (1 bps = 0.01%). No floats outside display formatting.

export const MAX_AMOUNT_CENTS = 100_000_000;
export const MAX_BPS = 10_000;

function assertInt(value: number, name: string): void {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new RangeError(name + " must be a whole number");
  }
}

/** Throws unless value is a whole number of cents within +/- MAX_AMOUNT_CENTS. */
export function assertCents(value: number, name = "amount"): number {
  assertInt(value, name);
  if (Math.abs(value) > MAX_AMOUNT_CENTS) throw new RangeError(name + " is over the per-amount limit");
  return value;
}

function assertBps(value: number, name = "rate"): number {
  assertInt(value, name);
  if (value < 0 || value > MAX_BPS) throw new RangeError(name + " must be between 0 and 10000 basis points");
  return value;
}

/** Whole-number clamp. Non-finite input throws instead of silently becoming a bound. */
export function clampInt(value: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new RangeError("value must be a finite number");
  assertInt(min, "min");
  assertInt(max, "max");
  if (min > max) throw new RangeError("min is greater than max");
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

/**
 * Take fee for one line: floor((gross * bps + 5000) / 10000), which is half-up
 * rounding. Optional per-line minimum and maximum are applied after rounding. If
 * they conflict, the maximum wins. The fee is then capped at the line amount, so
 * a minimum fee on a very cheap item never takes more than the item sold for.
 * The fixed fee is per sub-order, so it is added separately (subOrderFeeCents).
 */
export function feeCents(grossCents: number, bps: number, opts: { minCents?: number; maxCents?: number } = {}): number {
  assertCents(grossCents, "gross");
  if (grossCents < 0) throw new RangeError("gross cannot be negative");
  assertBps(bps);
  let fee = Math.floor((grossCents * bps + 5000) / 10000);
  if (opts.minCents !== undefined) fee = Math.max(fee, assertCents(opts.minCents, "minimum fee"));
  if (opts.maxCents !== undefined) fee = Math.min(fee, assertCents(opts.maxCents, "maximum fee"));
  return Math.min(fee, grossCents);
}

/** Sum of the per-line fees plus the fixed fee for the sub-order. */
export function subOrderFeeCents(lineFees: number[], fixedCents = 0): number {
  assertCents(fixedCents, "fixed fee");
  let total = fixedCents;
  for (const f of lineFees) total += assertCents(f, "line fee");
  return assertCents(total, "sub-order fee");
}

/**
 * Split an amount across weights by largest remainder. The parts always sum to
 * the total. Ties on the remainder go to the smaller tie key (line id) first,
 * then to the earlier position. A negative total is split as its absolute
 * value and the parts are negated.
 */
export function allocateLargestRemainder(total: number, weights: number[], tieKeys?: string[]): number[] {
  assertCents(total, "total");
  if (tieKeys && tieKeys.length !== weights.length) throw new RangeError("tieKeys must match weights");
  if (weights.length === 0) {
    if (total === 0) return [];
    throw new RangeError("cannot allocate to nothing");
  }
  for (const w of weights) {
    assertInt(w, "weight");
    if (w < 0) throw new RangeError("weights cannot be negative");
  }
  const sign = total < 0 ? -1 : 1;
  const abs = BigInt(Math.abs(total));
  const ZERO = BigInt(0);
  const ONE = BigInt(1);
  const sumW = weights.reduce((a, w) => a + BigInt(w), ZERO);
  if (sumW === ZERO) {
    if (total === 0) return weights.map(() => 0);
    throw new RangeError("weights sum to zero");
  }
  const parts: bigint[] = [];
  const rems: bigint[] = [];
  let assigned = ZERO;
  for (const w of weights) {
    const num = abs * BigInt(w);
    const q = num / sumW;
    parts.push(q);
    rems.push(num % sumW);
    assigned += q;
  }
  let left = Number(abs - assigned);
  const order = weights.map((_, i) => i).sort((a, b) => {
    if (rems[a] !== rems[b]) return rems[a] > rems[b] ? -1 : 1;
    if (tieKeys && tieKeys[a] !== tieKeys[b]) return tieKeys[a] < tieKeys[b] ? -1 : 1;
    return a - b;
  });
  for (let k = 0; left > 0; k = (k + 1) % order.length) {
    parts[order[k]] += ONE;
    left -= 1;
  }
  return parts.map((p) => sign * Number(p));
}

/** floor(amount * num / den), exact. Used as kept(refunded) = proportionKept(amount, gross - refundedCum, gross). */
export function proportionKept(amount: number, num: number, den: number): number {
  assertCents(amount, "amount");
  if (amount < 0) throw new RangeError("amount cannot be negative");
  assertInt(num, "numerator");
  assertInt(den, "denominator");
  if (den <= 0) throw new RangeError("denominator must be positive");
  if (num < 0 || num > den) throw new RangeError("numerator must be between 0 and the denominator");
  return Number((BigInt(amount) * BigInt(num)) / BigInt(den));
}

/**
 * How much of a fee, commission or tax amount to reverse when the refunded
 * total moves from previousRefunded to newRefunded (both cumulative, of gross).
 * Delta = previousKept - newKept, so partial refunds add up exactly and a full
 * refund returns every cent.
 */
export function refundReversalDelta(amount: number, gross: number, previousRefunded: number, newRefunded: number): number {
  assertInt(gross, "gross");
  if (gross <= 0) throw new RangeError("gross must be positive");
  assertInt(previousRefunded, "previous refunded");
  assertInt(newRefunded, "new refunded");
  if (previousRefunded < 0 || newRefunded < previousRefunded || newRefunded > gross) {
    throw new RangeError("refunded totals must rise and stay within gross");
  }
  return proportionKept(amount, gross - previousRefunded, gross) - proportionKept(amount, gross - newRefunded, gross);
}
