import type { CommercialTerms, MarketListing, Prisma, Seller, SellerTier } from "@prisma/client";
import { db } from "@/lib/db";
import { marketAuditTx, type AuditBy } from "./audit-row";
import { MarketRuleError } from "./errors";
import { auditRefusals, refuseOwnShop } from "./party";
import { assertTermsTarget } from "./terms-scope";
import { buildLineTerms, type LineTerms } from "./terms-snapshot";
import { TERMS_FIELDS, assertInheritedFeeRange, assertTermsInput, planSupersede, resolveTerms, type ResolvedTerms, type TermsFields, type TermsScopeName } from "./terms";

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

/** The wider rows a scope inherits from, in effect at a given time. */
async function widerRows(tx: Prisma.TransactionClient, scope: TermsScopeName, scopeRef: string | null, at: Date): Promise<CommercialTerms[]> {
  if (scope === "GLOBAL" || !scopeRef) return [];
  const chain: Prisma.CommercialTermsWhereInput[] = [{ scope: "GLOBAL" }];
  if (scope === "SELLER") {
    const seller = await tx.seller.findUniqueOrThrow({ where: { id: scopeRef }, select: { tier: true } });
    chain.push({ scope: "TIER", scopeRef: seller.tier });
  }
  if (scope === "PRODUCT") {
    const listing = await tx.marketListing.findUniqueOrThrow({ where: { id: scopeRef }, select: { categoryId: true, sellerId: true, seller: { select: { tier: true } } } });
    chain.push({ scope: "CATEGORY", scopeRef: listing.categoryId }, { scope: "TIER", scopeRef: listing.seller.tier }, { scope: "SELLER", scopeRef: listing.sellerId });
  }
  return tx.commercialTerms.findMany({ where: { effectiveFrom: { lte: at }, AND: [{ OR: [{ effectiveTo: null }, { effectiveTo: { gt: at } }] }, { OR: chain }] } });
}

/** Adds a version and closes the ones it replaces, in one transaction with the audit entries. Existing rows only ever get an effectiveTo. */
export async function createTermsVersion(input: NewTermsInput, createdBy: string, by: AuditBy): Promise<NewTermsResult> {
  const { scope, scopeRef } = input;
  return auditRefusals(by, () => db.$transaction(async (tx) => {
    // One writer per scope at a time, so two saves can't take the same version number.
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${"market-terms:" + scope + ":" + (scopeRef ?? "")}))`;
    const now = new Date();
    const effectiveFrom = input.effectiveFrom ?? now;
    assertTermsInput({ ...input, effectiveFrom }, now);
    await assertTermsTarget(scope, scopeRef, {
      category: async (id) => (await tx.marketCategory.count({ where: { id } })) > 0,
      seller: async (id) => (await tx.seller.count({ where: { id } })) > 0,
      listing: async (id) => (await tx.marketListing.count({ where: { id } })) > 0,
    });
    // Terms for one shop or one listing set what that shop pays us and when it's paid.
    const shopId = scope === "SELLER" ? scopeRef : scope === "PRODUCT" && scopeRef ? (await tx.marketListing.findUniqueOrThrow({ where: { id: scopeRef }, select: { sellerId: true } })).sellerId : null;
    if (shopId) await refuseOwnShop(tx, by, shopId, "terms");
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
    const superseded = planSupersede(existing, effectiveFrom, input.effectiveTo);
    for (const row of superseded) {
      await tx.commercialTerms.update({ where: { id: row.id }, data: { effectiveTo: row.effectiveTo } });
    }
    const version = existing.reduce((max, r) => Math.max(max, r.version), 0) + 1;
    assertInheritedFeeRange({ ...input, id: "new", version, effectiveFrom }, await widerRows(tx, scope, scopeRef, effectiveFrom));
    const created = await tx.commercialTerms.create({ data: { ...input, effectiveFrom, version, createdBy } });
    await marketAuditTx(tx, "market.terms.created", {
      ...by, resource: "CommercialTerms", resourceId: created.id,
      metadata: {
        scope, scopeRef, version,
        effectiveFrom: created.effectiveFrom,
        effectiveTo: created.effectiveTo,
        agreementVersion: created.agreementVersion,
        terms: Object.fromEntries(TERMS_FIELDS.map((f) => [f, created[f]])),
      },
    });
    for (const row of superseded) {
      await marketAuditTx(tx, "market.terms.superseded", {
        ...by, resource: "CommercialTerms", resourceId: row.id,
        metadata: { scope, scopeRef, version: row.version, supersededByVersion: version, effectiveTo: row.effectiveTo },
      });
    }
    return { created, superseded };
  }));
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

/**
 * The terms for selling one listing, from all five scopes, ready to save on an
 * order line. Use this for a sale, never resolveSellerTerms(), which leaves out
 * CATEGORY and PRODUCT terms. Throws TermsNotConfiguredError when no GLOBAL row
 * is in effect, and MarketRuleError when the seller would fund the commission.
 */
export async function resolveLineTerms(
  { seller, listing, at }: {
    seller: Pick<Seller, "id" | "tier" | "agreementAcceptedVersion">;
    listing: Pick<MarketListing, "id" | "sellerId" | "categoryId">;
    at: Date;
  },
  client: Pick<Prisma.TransactionClient, "commercialTerms"> = db,
): Promise<LineTerms> {
  if (listing.sellerId !== seller.id) throw new RangeError("the listing belongs to another seller");
  const candidates = await client.commercialTerms.findMany({
    where: {
      effectiveFrom: { lte: at },
      AND: [
        { OR: [{ effectiveTo: null }, { effectiveTo: { gt: at } }] },
        {
          OR: [
            { scope: "GLOBAL" },
            { scope: "CATEGORY", scopeRef: listing.categoryId },
            { scope: "TIER", scopeRef: seller.tier },
            { scope: "SELLER", scopeRef: seller.id },
            { scope: "PRODUCT", scopeRef: listing.id },
          ],
        },
      ],
    },
  });
  return buildLineTerms(resolveTerms({ scopeChain: candidates, at }), seller.agreementAcceptedVersion);
}
