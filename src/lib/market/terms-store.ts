import type { CommercialTerms, SellerTier } from "@prisma/client";
import { db } from "@/lib/db";
import { MarketRuleError } from "./errors";
import { assertTermsInput, planSupersede, resolveTerms, type ResolvedTerms, type TermsFields, type TermsScopeName } from "./terms";

export interface NewTermsInput extends TermsFields {
  scope: TermsScopeName;
  scopeRef: string | null;
  /** Null means now. */
  effectiveFrom: Date | null;
  effectiveTo: Date | null;
  agreementVersion: number | null;
  note: string | null;
}

export interface NewTermsResult {
  created: CommercialTerms;
  superseded: { id: string; version: number; effectiveTo: Date }[];
}

const SELLER_TIERS: SellerTier[] = ["NEW", "TRUSTED", "TOP"];

/** Adds a version and closes the ones it replaces, in one transaction. Existing rows only ever get an effectiveTo. */
export async function createTermsVersion(input: NewTermsInput, createdBy: string): Promise<NewTermsResult> {
  const { scope, scopeRef } = input;
  if (scope === "CATEGORY" || scope === "PRODUCT") {
    throw new MarketRuleError("terms_scope_unavailable", "Category and product terms aren't available until the catalog is built.", 400);
  }
  if (scope === "TIER" && !SELLER_TIERS.some((t) => t === scopeRef)) {
    throw new MarketRuleError("terms_invalid", "Choose a seller tier.", 400);
  }
  return db.$transaction(async (tx) => {
    // One writer per scope at a time, so two saves can't take the same version number.
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${"market-terms:" + scope + ":" + (scopeRef ?? "")}))`;
    const now = new Date();
    const effectiveFrom = input.effectiveFrom ?? now;
    assertTermsInput({ ...input, effectiveFrom }, now);
    if (scope === "SELLER" && !(await tx.seller.findUnique({ where: { id: scopeRef ?? "" }, select: { id: true } }))) {
      throw new MarketRuleError("seller_not_found", "That seller doesn't exist.", 404);
    }
    if (input.agreementVersion !== null) {
      const agreement = await tx.marketDocument.findUnique({
        where: { kind_version: { kind: "SELLER_AGREEMENT", version: input.agreementVersion } },
        select: { status: true },
      });
      if (!agreement || agreement.status === "DRAFT") {
        throw new MarketRuleError("terms_invalid", "That seller agreement version hasn't been published.", 400);
      }
    }
    const existing = await tx.commercialTerms.findMany({
      where: { scope, scopeRef },
      select: { id: true, version: true, effectiveFrom: true, effectiveTo: true },
    });
    const superseded = planSupersede(existing, effectiveFrom);
    for (const row of superseded) {
      await tx.commercialTerms.update({ where: { id: row.id }, data: { effectiveTo: row.effectiveTo } });
    }
    const version = existing.reduce((max, r) => Math.max(max, r.version), 0) + 1;
    const created = await tx.commercialTerms.create({ data: { ...input, effectiveFrom, version, createdBy } });
    return { created, superseded };
  });
}

/** Seller-level terms (GLOBAL, TIER, SELLER). Throws TermsNotConfiguredError when no GLOBAL row is in effect. */
export async function resolveSellerTerms(
  seller: { id: string; tier: SellerTier },
  at: Date = new Date(),
): Promise<ResolvedTerms & { rows: CommercialTerms[] }> {
  const candidates = await db.commercialTerms.findMany({
    where: {
      effectiveFrom: { lte: at },
      AND: [
        { OR: [{ effectiveTo: null }, { effectiveTo: { gt: at } }] },
        { OR: [{ scope: "GLOBAL" }, { scope: "TIER", scopeRef: seller.tier }, { scope: "SELLER", scopeRef: seller.id }] },
      ],
    },
  });
  const resolved = resolveTerms({ scopeChain: candidates, at });
  const used = new Set(resolved.sources.map((s) => s.id));
  return { ...resolved, rows: candidates.filter((r) => used.has(r.id)) };
}
