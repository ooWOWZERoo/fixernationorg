// Commercial terms rules. Pure: imports only the typed errors.
// terms-store.ts adds the database reads and writes.
import { MarketRuleError, TermsNotConfiguredError } from "./errors";

/** Widest scope first. A narrower scope overrides field by field. */
export const TERMS_SCOPES = ["GLOBAL", "CATEGORY", "TIER", "SELLER", "PRODUCT"] as const;
export type TermsScopeName = (typeof TERMS_SCOPES)[number];
export type FeePayerName = "SELLER" | "PLATFORM";

export interface TermsFields {
  takeRateBps: number | null;
  fixedFeeCents: number | null;
  minFeeCents: number | null;
  maxFeeCents: number | null;
  processingPaidBy: FeePayerName | null;
  commissionCapBps: number | null;
  commissionFundedBy: FeePayerName | null;
  memberDiscountFundedBy: FeePayerName | null;
  returnWindowDays: number | null;
  payoutDelayDays: number | null;
  /** These three only count while the matching value on the Policy page is set too. See reserve-core.ts. */
  reserveBps: number | null;
  /** Missing in terms saved before it existed, which means no reserve. */
  reserveReleaseDays: number | null;
  holdDaysNewSeller: number | null;
}

export const TERMS_FIELDS = [
  "takeRateBps",
  "fixedFeeCents",
  "minFeeCents",
  "maxFeeCents",
  "processingPaidBy",
  "commissionCapBps",
  "commissionFundedBy",
  "memberDiscountFundedBy",
  "returnWindowDays",
  "payoutDelayDays",
  "reserveBps",
  "reserveReleaseDays",
  "holdDaysNewSeller",
] as const satisfies readonly (keyof TermsFields)[];

/** A GLOBAL row is the last fallback, so it must answer these itself. */
export const GLOBAL_REQUIRED_FIELDS = ["takeRateBps", "processingPaidBy", "commissionFundedBy", "memberDiscountFundedBy"] as const satisfies readonly (keyof TermsFields)[];

export interface TermsRow extends TermsFields {
  id: string;
  scope: TermsScopeName;
  scopeRef: string | null;
  version: number;
  effectiveFrom: Date;
  effectiveTo: Date | null;
}

export interface ResolvedTerms {
  terms: TermsFields;
  /** The rows used, widest scope first. */
  sources: { id: string; version: number }[];
}

/** effectiveFrom is inclusive, effectiveTo is exclusive. */
export function isInEffect(row: Pick<TermsRow, "effectiveFrom" | "effectiveTo">, at: Date): boolean {
  const t = at.getTime();
  return row.effectiveFrom.getTime() <= t && (row.effectiveTo === null || row.effectiveTo.getTime() > t);
}

/**
 * Field-level cascade: GLOBAL, CATEGORY, TIER, SELLER, PRODUCT. A null field
 * inherits from the wider scope; zero is a real value and overrides.
 * scopeChain holds the candidate rows for one sale, in any order, with at most
 * one scopeRef per scope. Rows of one scope may overlap: the highest version
 * wins, which is how a temporary rate sits on top of a standing one. Throws when no GLOBAL row is in effect.
 */
export function resolveTerms({ scopeChain, at }: { scopeChain: TermsRow[]; at: Date }): ResolvedTerms {
  if (Number.isNaN(at.getTime())) throw new RangeError("at must be a valid date");
  const chosen = new Map<TermsScopeName, TermsRow>();
  const refs = new Map<TermsScopeName, string | null>();
  for (const row of scopeChain) {
    if ((row.scope === "GLOBAL") !== (row.scopeRef === null)) throw new RangeError("scopeRef does not fit scope " + row.scope);
    if (refs.has(row.scope) && refs.get(row.scope) !== row.scopeRef) throw new RangeError("more than one scopeRef for scope " + row.scope);
    refs.set(row.scope, row.scopeRef);
    if (!isInEffect(row, at)) continue;
    const current = chosen.get(row.scope);
    if (!current || row.version > current.version) chosen.set(row.scope, row);
  }
  if (!chosen.has("GLOBAL")) throw new TermsNotConfiguredError();

  const terms = Object.fromEntries(TERMS_FIELDS.map((f) => [f, null])) as unknown as TermsFields;
  const sources: ResolvedTerms["sources"] = [];
  for (const scope of TERMS_SCOPES) {
    const row = chosen.get(scope);
    if (!row) continue;
    sources.push({ id: row.id, version: row.version });
    for (const field of TERMS_FIELDS) {
      const value = row[field];
      if (value !== null && value !== undefined) Object.assign(terms, { [field]: value });
    }
  }
  return { terms, sources };
}

/**
 * Which existing rows of the same scope must be closed when a new version
 * starts. The newest version wins from its start date on, so a row that was
 * scheduled to start later is closed at its own start and never takes effect.
 *
 * A version with an end date (a promotional rate) closes nothing. It wins while
 * it runs because resolveTerms picks the highest version in effect, and when it
 * ends the row underneath applies again. Closing that row here would lose the
 * seller's standing rate for good, because rows can't be reopened.
 */
export function planSupersede(
  rows: Pick<TermsRow, "id" | "version" | "effectiveFrom" | "effectiveTo">[],
  effectiveFrom: Date,
  effectiveTo: Date | null,
): { id: string; version: number; effectiveTo: Date }[] {
  if (effectiveTo !== null) return [];
  const from = effectiveFrom.getTime();
  return rows
    .filter((r) => r.effectiveTo === null || r.effectiveTo.getTime() > from)
    .map((r) => ({ id: r.id, version: r.version, previous: r.effectiveTo, effectiveTo: new Date(Math.max(from, r.effectiveFrom.getTime())) }))
    .filter((r) => r.previous === null || r.previous.getTime() !== r.effectiveTo.getTime())
    .map(({ id, version, effectiveTo }) => ({ id, version, effectiveTo }));
}

export function isFeeRangeReversed(terms: Pick<TermsFields, "minFeeCents" | "maxFeeCents">): boolean {
  return terms.minFeeCents !== null && terms.maxFeeCents !== null && terms.minFeeCents > terms.maxFeeCents;
}

/**
 * A row that sets only one end of the fee range inherits the other, so the pair
 * is checked against the wider rows in effect when it starts. This can't cover
 * a wider row that changes later: then the maximum wins (see feeCents).
 */
export function assertInheritedFeeRange(row: TermsRow, widerRows: TermsRow[]): void {
  if ((row.minFeeCents === null) === (row.maxFeeCents === null)) return;
  const at = row.effectiveFrom;
  if (!widerRows.some((r) => r.scope === "GLOBAL" && isInEffect(r, at))) return; // nothing to inherit yet
  if (isFeeRangeReversed(resolveTerms({ scopeChain: [...widerRows, row], at }).terms)) {
    throw new MarketRuleError("terms_invalid", "With the fees inherited from wider terms, the minimum fee would be higher than the maximum fee. Set both here.", 400);
  }
}

/** Throws MarketRuleError (400) when a proposed row cannot be stored. */
export function assertTermsInput(
  input: TermsFields & { scope: TermsScopeName; scopeRef: string | null; effectiveFrom: Date; effectiveTo: Date | null },
  now: Date,
): void {
  const refuse = (message: string): never => {
    throw new MarketRuleError("terms_invalid", message, 400);
  };
  if (input.scope === "GLOBAL") {
    if (input.scopeRef !== null) refuse("Global terms apply to everyone, so leave the reference empty.");
    if (GLOBAL_REQUIRED_FIELDS.some((f) => input[f] === null)) {
      refuse("Global terms need a take rate, and who pays for processing, commission and member discounts.");
    }
    if (input.effectiveTo !== null) refuse("Global terms can't have an end date. Add a new version instead.");
  } else if (!input.scopeRef) {
    refuse("Choose what these terms apply to.");
  }
  if (input.commissionFundedBy === "SELLER") refuse("Seller-funded commission isn't available yet.");
  if (isFeeRangeReversed(input)) refuse("The minimum fee is higher than the maximum fee.");
  if (input.effectiveFrom.getTime() < now.getTime()) refuse("Terms can't start in the past.");
  if (input.effectiveTo !== null && input.effectiveTo.getTime() <= input.effectiveFrom.getTime()) refuse("The end date must be after the start date.");
}
