// The seller's "Fees and payouts" page: what we'd take from an order placed now, and when it would be paid. It reads the
// same terms, rules and policy values the checkout and the payout run use. A value nobody has set is null, never a number.
import type { Seller } from "@prisma/client";
import { db } from "@/lib/db";
import { MarketRuleError, TermsNotConfiguredError } from "./errors";
import { payoutDelayDays, termsDays } from "./fulfilment-core";
import { getPolicyNumber } from "./policy";
import { inForce, newSellerExtraDays } from "./reserve-core";
import { getMarketRules, readRule } from "./rules";
import { WEEKDAYS } from "./rules-core";
import { formatBps, formatCents } from "./terms-form";
import { resolveTerms, type TermsFields } from "./terms";

const DAY_MS = 86_400_000;
const MAX_LISTINGS = 500;
const DAY_NAMES: Record<(typeof WEEKDAYS)[number], string> = { MON: "Monday", TUE: "Tuesday", WED: "Wednesday", THU: "Thursday", FRI: "Friday", SAT: "Saturday", SUN: "Sunday" };

type FeeTerms = Pick<TermsFields, "takeRateBps" | "fixedFeeCents" | "minFeeCents" | "maxFeeCents">;

/** "15% of the item price, at least $1.00 and no more than $50.00, plus $0.30 for each order". Null without a rate. */
export function feeText(t: FeeTerms): string | null {
  if (t.takeRateBps === null) return null;
  const limits = [t.minFeeCents ? "at least " + formatCents(t.minFeeCents) : null, t.maxFeeCents !== null ? "no more than " + formatCents(t.maxFeeCents) : null].filter((x) => x !== null).join(" and ");
  return formatBps(t.takeRateBps) + " of the item price" + (limits && ", " + limits) + (t.fixedFeeCents ? ", plus " + formatCents(t.fixedFeeCents) + " for each order" : "");
}

export interface SellerFees {
  /** Null while no terms are in effect. Nothing can be sold then either. */
  fee: string | null;
  takeRate: string | null;
  cardFeePaidBy: "SELLER" | "PLATFORM" | null;
  /** Listings whose fee isn't the one above, because of their category or their own terms. */
  otherFees: { fee: string; titles: string[] }[];
  /** "Monday" */
  payoutDay: string | null;
  /** Days after delivery, for an order placed and delivered today. */
  waitDays: number | null;
  /** Days after a service is done and paid for. Null when they don't offer one. */
  serviceWaitDays: number | null;
  /** Only while a new seller's own rules make them wait longer. */
  newSeller: { usualDays: number; until: string | null } | null;
  /** Only when it would really be kept: a New seller, terms that name one, and both policy values set. */
  reserve: { rate: string; days: number } | null;
}

/** Null instead of the error when no terms are in effect. */
function resolve(rows: Parameters<typeof resolveTerms>[0]["scopeChain"], at: Date): TermsFields | null {
  try {
    return resolveTerms({ scopeChain: rows, at }).terms;
  } catch (err) {
    if (err instanceof TermsNotConfiguredError) return null;
    throw err;
  }
}

async function rulesOrNull<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (err) {
    if (err instanceof MarketRuleError) return null;
    throw err;
  }
}

export async function loadSellerFees(seller: Pick<Seller, "id" | "tier" | "activatedAt">, now: Date = new Date()): Promise<SellerFees> {
  const listings = await db.marketListing.findMany({ where: { sellerId: seller.id }, orderBy: [{ title: "asc" }, { id: "asc" }], take: MAX_LISTINGS, select: { id: true, title: true, categoryId: true, type: true } });
  const [rows, cadence, waits, serviceDays, extra, reserveBps, reserveDays] = await Promise.all([
    db.commercialTerms.findMany({
      where: {
        effectiveFrom: { lte: now },
        AND: [
          { OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }] },
          { OR: [{ scope: "GLOBAL" }, { scope: "TIER", scopeRef: seller.tier }, { scope: "SELLER", scopeRef: seller.id }, { scope: "CATEGORY", scopeRef: { in: listings.map((l) => l.categoryId) } }, { scope: "PRODUCT", scopeRef: { in: listings.map((l) => l.id) } }] },
        ],
      },
    }),
    rulesOrNull(() => getMarketRules(["payoutCadence"])),
    rulesOrNull(() => getMarketRules(["payoutDelayDays", "newSellerDelayDays", "newSellerPeriodDays"])),
    listings.some((l) => l.type === "SERVICE") ? readRule("serviceReleaseDays") : null,
    getPolicyNumber("holds.newSellerDays"), getPolicyNumber("reserves.newSellerBps"), getPolicyNumber("reserves.releaseDays"),
  ]);
  const terms = resolve(rows.filter((r) => r.scope !== "CATEGORY" && r.scope !== "PRODUCT"), now);
  const fee = terms && feeText(terms);
  const others = new Map<string, string[]>();
  for (const l of listings) {
    const own = terms && resolve(rows.filter((r) => (r.scope !== "CATEGORY" || r.scopeRef === l.categoryId) && (r.scope !== "PRODUCT" || r.scopeRef === l.id)), now);
    const text = own && feeText(own);
    if (text && text !== fee) others.set(text, [...(others.get(text) ?? []), l.title]);
  }

  // The sum the delivery code does, for an order sold and delivered now.
  const snapshot = { terms };
  const waitOf = (base: number | null, tier: Seller["tier"]) => waits && payoutDelayDays({ deliveredAt: now, snapshot: base, tier, activatedAt: seller.activatedAt, rules: waits, newSellerExtraDays: newSellerExtraDays([snapshot], extra) });
  const named = termsDays(snapshot, "payoutDelayDays");
  const waitDays = waitOf(named, seller.tier), usualDays = waitOf(named, "TRUSTED");
  const isNew = waits !== null && waitDays !== null && usualDays !== null && waitDays > usualDays;
  const rate = seller.tier === "NEW" ? inForce(terms?.reserveBps ?? null, reserveBps) : null;
  const kept = inForce(termsDays(snapshot, "reserveReleaseDays"), reserveDays);
  return {
    fee, takeRate: terms?.takeRateBps == null ? null : formatBps(terms.takeRateBps), cardFeePaidBy: terms?.processingPaidBy ?? null,
    otherFees: [...others].map(([text, titles]) => ({ fee: text, titles })),
    payoutDay: cadence && DAY_NAMES[cadence.payoutCadence.day],
    waitDays, serviceWaitDays: serviceDays === null ? null : waitOf(serviceDays, seller.tier),
    newSeller: isNew ? { usualDays, until: seller.activatedAt && new Date(seller.activatedAt.getTime() + waits.newSellerPeriodDays * DAY_MS).toISOString() } : null,
    reserve: rate && kept ? { rate: formatBps(rate), days: kept } : null,
  };
}
