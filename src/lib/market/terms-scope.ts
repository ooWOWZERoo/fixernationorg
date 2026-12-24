// Checks that a terms version points at something real. Pure: imports only the typed errors.
import { MarketRuleError } from "./errors";
import type { TermsScopeName } from "./terms";

export interface TermsTargetLookup {
  category(id: string): Promise<boolean>;
  seller(id: string): Promise<boolean>;
  listing(id: string): Promise<boolean>;
}

const SELLER_TIERS = ["NEW", "TRUSTED", "TOP"];

/** Throws MarketRuleError when the reference doesn't fit the scope or doesn't exist. */
export async function assertTermsTarget(scope: TermsScopeName, scopeRef: string | null, exists: TermsTargetLookup): Promise<void> {
  if (scope === "GLOBAL") return; // assertTermsInput refuses a reference here
  if (scope === "TIER") {
    if (!SELLER_TIERS.some((t) => t === scopeRef)) throw new MarketRuleError("terms_invalid", "Choose a seller tier.", 400);
    return;
  }
  if (!scopeRef) throw new MarketRuleError("terms_invalid", "Choose what these terms apply to.", 400);
  if (scope === "CATEGORY" && !(await exists.category(scopeRef))) {
    throw new MarketRuleError("category_not_found", "That category doesn't exist.", 404);
  }
  if (scope === "SELLER" && !(await exists.seller(scopeRef))) {
    throw new MarketRuleError("seller_not_found", "That seller doesn't exist.", 404);
  }
  if (scope === "PRODUCT" && !(await exists.listing(scopeRef))) {
    throw new MarketRuleError("listing_not_found", "That listing doesn't exist.", 404);
  }
}
