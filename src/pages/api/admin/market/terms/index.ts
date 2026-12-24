import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { db } from "@/lib/db";
import { requireStaff } from "@/lib/analytics/admin-auth";
import { auditAs, badInput, requireMarketAdmin, sendRuleError } from "@/lib/market/admin-api";
import { MAX_AMOUNT_CENTS, MAX_BPS } from "@/lib/market/money";
import { TERMS_FIELDS, TERMS_SCOPES, type TermsScopeName } from "@/lib/market/terms";
import { createTermsVersion } from "@/lib/market/terms-store";

const PAGE_SIZE = 100;

const scope = z.enum(TERMS_SCOPES);
const whole = (max: number) => z.number().int("Use a whole number.").min(0).max(max).nullable().default(null);
const payer = z.enum(["SELLER", "PLATFORM"]).nullable().default(null);
const when = z.string().datetime({ offset: true, message: "Enter a valid date and time." }).transform((v) => new Date(v)).nullable().default(null);

const querySchema = z.object({
  scope: scope.optional(),
  scopeRef: z.string().min(1).max(64).optional(),
  page: z.coerce.number().int().min(1).max(10000).default(1),
});

// A version is a full statement of its scope: a field left out is null, which means "inherit".
const createSchema = z
  .object({
    scope,
    scopeRef: z.string().min(1).max(64).nullable().default(null),
    takeRateBps: whole(MAX_BPS),
    fixedFeeCents: whole(MAX_AMOUNT_CENTS),
    minFeeCents: whole(MAX_AMOUNT_CENTS),
    maxFeeCents: whole(MAX_AMOUNT_CENTS),
    processingPaidBy: payer,
    commissionCapBps: whole(MAX_BPS),
    commissionFundedBy: payer,
    memberDiscountFundedBy: payer,
    returnWindowDays: whole(3650),
    payoutDelayDays: whole(3650),
    reserveBps: whole(MAX_BPS),
    holdDaysNewSeller: whole(3650),
    effectiveFrom: when,
    effectiveTo: when,
    agreementVersion: z.number().int().min(1).max(1_000_000).nullable().default(null),
    note: z.string().trim().max(1000).nullable().default(null),
  })
  .strict();

// GET: version history (any admin). POST: add a version and close the one it replaces (Super Admin only).
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "GET") {
    if (!(await requireStaff(req, res))) return;
    const parsed = querySchema.safeParse(req.query);
    if (!parsed.success) return badInput(res, parsed.error);
    const { page, ...where } = parsed.data;
    const [total, terms] = await Promise.all([
      db.commercialTerms.count({ where }),
      db.commercialTerms.findMany({
        where,
        orderBy: [{ scope: "asc" }, { scopeRef: "asc" }, { version: "desc" }],
        skip: (page - 1) * PAGE_SIZE,
        take: PAGE_SIZE,
      }),
    ]);
    // Names for the rows about one category, seller or listing, so the history can say what they apply to.
    const refs = (scope: TermsScopeName) => [...new Set(terms.flatMap((t) => (t.scope === scope && t.scopeRef ? [t.scopeRef] : [])))];
    const [categories, sellers, listings] = await Promise.all([
      db.marketCategory.findMany({ where: { id: { in: refs("CATEGORY") } }, select: { id: true, name: true } }),
      db.seller.findMany({ where: { id: { in: refs("SELLER") } }, select: { id: true, displayName: true } }),
      db.marketListing.findMany({ where: { id: { in: refs("PRODUCT") } }, select: { id: true, title: true } }),
    ]);
    const targetNames = Object.fromEntries([
      ...categories.map((c) => [c.id, c.name]),
      ...sellers.map((s) => [s.id, s.displayName]),
      ...listings.map((l) => [l.id, l.title]),
    ]);
    return res.status(200).json({ terms, total, page, pageSize: PAGE_SIZE, targetNames });
  }

  if (req.method === "POST") {
    const actor = await requireMarketAdmin(req, res, { superAdminOnly: true });
    if (!actor) return;
    const parsed = createSchema.safeParse(req.body);
    if (!parsed.success) return badInput(res, parsed.error);
    try {
      const { created, superseded } = await createTermsVersion(parsed.data, actor.id);
      await auditAs(req, actor, "market.terms.created", "CommercialTerms", created.id, {
        scope: created.scope,
        scopeRef: created.scopeRef,
        version: created.version,
        effectiveFrom: created.effectiveFrom,
        effectiveTo: created.effectiveTo,
        agreementVersion: created.agreementVersion,
        terms: Object.fromEntries(TERMS_FIELDS.map((f) => [f, created[f]])),
      });
      for (const row of superseded) {
        await auditAs(req, actor, "market.terms.superseded", "CommercialTerms", row.id, {
          scope: created.scope,
          scopeRef: created.scopeRef,
          version: row.version,
          supersededByVersion: created.version,
          effectiveTo: row.effectiveTo,
        });
      }
      return res.status(201).json({ terms: created, superseded });
    } catch (err) {
      return sendRuleError(res, err);
    }
  }

  res.setHeader("Allow", "GET, POST");
  return res.status(405).json({ error: "Method not allowed" });
}
