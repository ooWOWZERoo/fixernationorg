// Which commission rule prices a sale. Pure: no imports, so it can be unit tested.

/** Fixer Market sales. Priced only by rules scoped to this value (see market/commission.ts), never by a catch-all. */
export const MARKET_APPLIES_TO = "MARKET" as const;

// Most-specific-wins: a rule scoped to this product type beats the
// catch-all (appliesTo === null); ties break on the higher rate.
// No ProductType is called MARKET, so a MARKET rule is never eligible here.
export function pickRule<T extends { appliesTo: string | null; rate: unknown }>(
  rules: T[],
  productType: string | null
): T | null {
  const eligible = rules.filter((r) => r.appliesTo === null || r.appliesTo === productType);
  if (eligible.length === 0) return null;

  return eligible.reduce((best, candidate) => {
    const bestSpecific = best.appliesTo !== null;
    const candidateSpecific = candidate.appliesTo !== null;
    if (candidateSpecific !== bestSpecific) return candidateSpecific ? candidate : best;
    return Number(candidate.rate) > Number(best.rate) ? candidate : best;
  });
}
