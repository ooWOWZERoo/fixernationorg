// Seller credentials: a seller sends a license or insurance record, an admin checks it at the issuer's own
// register or certificate and writes down what they saw, and only then does a badge show. Every change writes
// its audit row in the same transaction. The full license or policy number is never stored.
import { Prisma, type MarketCredentialKind, type MarketCredentialStatus } from "@prisma/client";
import { db } from "@/lib/db";
import { sendTransactionalEmail } from "@/lib/email";
import { buildCredentialEmail, credentialNoticeCopy, type CredentialNotice } from "@/lib/emails/market-credential";
import { createNotification } from "@/lib/notifications";
import { siteOrigin } from "@/lib/site-origin";
import { marketAuditTx, type AuditBy } from "./audit-row";
import { errorKind } from "./connect-errors";
import {
  CHECKING_CLOSED, KIND_LABEL, buildBadges, credentialInputSchema, daysUntilExpiry, effectiveRequirement, effectiveStatus, expiryDay, expiryProblem, isExpired, isReplaced,
  localDay, missingCredentialKinds, normalizeCredentialInput, parseDay, reminderDue, safeZone,
  type Badge, type CredentialDecision, type CredentialKind, type CredentialStatus,
} from "./credential-rules";
import { loadCredentialPolicy, type CredentialPolicy } from "./credential-policy";
import { MarketRuleError } from "./errors";
import { isSellerSelf } from "./seller-access";
import type { Who } from "./seller-listings";

const TX = { timeout: 20_000, maxWait: 10_000 };
const PAGE_SIZE = 25;
const SWEEP_LIMIT = 500;
const RESOURCE = "MarketSellerCredential";
const notFound = () => new MarketRuleError("credential_not_found", "That credential doesn't exist.", 404);
const changed = () => new MarketRuleError("credential_changed", "Someone changed this just now. Reload it and try again.", 409);
const lower = (kind: CredentialKind) => KIND_LABEL[kind].toLowerCase();

// ---- the owner's switches ------------------------------------------------------

export { loadCredentialPolicy, type CredentialPolicy };

const closed = (policy: Extract<CredentialPolicy, { open: false }>) => new MarketRuleError("credentials_closed", policy.message, 409);

// ---- views -----------------------------------------------------------------------

const ROW_SELECT = {
  id: true, kind: true, status: true, issuer: true, referenceLast4: true, jurisdiction: true, expiresAt: true, checkedSource: true, checkedNote: true,
  verifiedAt: true, decisionNote: true, createdAt: true, updatedAt: true,
} satisfies Prisma.MarketSellerCredentialSelect;
type Row = Prisma.MarketSellerCredentialGetPayload<{ select: typeof ROW_SELECT }>;

export interface CredentialView {
  id: string;
  kind: CredentialKind;
  status: CredentialStatus;
  issuer: string;
  referenceLast4: string | null;
  jurisdiction: string | null;
  expiresOn: string | null;
  verifiedAt: string | null;
  decisionNote: string | null;
  createdAt: string;
}

export function credentialView(row: Row, now: Date, tz: string): CredentialView {
  return {
    id: row.id, kind: row.kind, status: effectiveStatus(row, now, tz), issuer: row.issuer, referenceLast4: row.referenceLast4, jurisdiction: row.jurisdiction,
    expiresOn: row.expiresAt ? expiryDay(row.expiresAt) : null, verifiedAt: row.verifiedAt?.toISOString() ?? null,
    // The note is the admin's reason for turning a record down or taking it off. What was checked stays with admins.
    decisionNote: row.status === "REJECTED" || row.status === "REVOKED" ? row.decisionNote : null,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listSellerCredentials(sellerId: string, tz: string, now = new Date()): Promise<CredentialView[]> {
  const rows = await db.marketSellerCredential.findMany({ where: { sellerId }, orderBy: [{ createdAt: "desc" }, { id: "asc" }], select: ROW_SELECT });
  return rows.map((r) => credentialView(r, now, tz));
}

/**
 * What the seller's application said, to save typing. These are hints the applicant wrote themselves and
 * nothing here is checked: the form never treats them as verified.
 */
export async function applicationHints(ownerUserId: string): Promise<{ licenseLast4: string | null; insuranceCarrier: string | null; insuranceExpiry: string | null }> {
  const application = await db.userApplication.findFirst({
    where: { userId: ownerUserId, type: "PROVIDER", providerDetail: { isNot: null } },
    orderBy: { createdAt: "desc" },
    select: { providerDetail: { select: { licenseNumber: true, insuranceCarrier: true, insuranceExpiry: true } } },
  });
  const d = application?.providerDetail;
  const license = d?.licenseNumber?.replace(/[^A-Za-z0-9]/g, "") ?? "";
  return { licenseLast4: license.length >= 4 ? license.slice(-4) : null, insuranceCarrier: d?.insuranceCarrier?.trim() || null, insuranceExpiry: d?.insuranceExpiry?.trim() || null };
}

// ---- telling the seller ----------------------------------------------------------

async function tellSeller(seller: { id: string; ownerUserId: string }, kind: CredentialNotice, what: string, note: string | null): Promise<void> {
  const copy = credentialNoticeCopy(kind, what, note);
  const link = "/account/seller/credentials?sellerId=" + encodeURIComponent(seller.id);
  await createNotification(seller.ownerUserId, "MARKET_CREDENTIAL_" + kind.toUpperCase(), copy.notificationTitle, copy.paragraphs[0], link);
  try {
    const owner = await db.user.findUnique({ where: { id: seller.ownerUserId }, select: { email: true } });
    if (owner) await sendTransactionalEmail({ to: owner.email, ...buildCredentialEmail({ kind, what, note, url: siteOrigin() + link }) });
  } catch (err) {
    console.error("[market] credential email failed:", errorKind(err));
  }
}

// ---- the seller sends one ----------------------------------------------------------

/** Only the owner of the shop may send one, whoever calls this. */
export async function submitCredential(who: Who, raw: unknown): Promise<CredentialView> {
  const { ctx, ip } = who;
  if (ctx.role !== "OWNER") throw new MarketRuleError("credential_owner_only", "Only the shop owner can send a license or insurance.", 403);
  const parsed = credentialInputSchema.safeParse(raw);
  if (!parsed.success) throw new MarketRuleError("credential_invalid", parsed.error.issues[0]?.message ?? "Please check the form.", 400);
  const input = normalizeCredentialInput(parsed.data);
  const policy = await loadCredentialPolicy();
  if (!policy.open) throw new MarketRuleError("credentials_closed", CHECKING_CLOSED, 409);
  if (!policy.kinds.includes(input.kind)) throw new MarketRuleError("credential_kind_closed", "We aren't checking " + lower(input.kind) + " yet.", 409);
  const tz = safeZone(ctx.seller.timezone);
  const now = new Date();
  if (policy.expiryRule === "issuer_date_required" && !input.expiresOn) {
    throw new MarketRuleError("credential_invalid", "Enter the expiry date the issuer shows on it.", 400);
  }
  if (input.expiresOn) {
    const problem = expiryProblem(input.expiresOn, now, tz);
    if (problem) throw new MarketRuleError("credential_invalid", problem, 400);
  }
  try {
    const row = await db.$transaction(async (tx) => {
      const created = await tx.marketSellerCredential.create({
        data: {
          sellerId: ctx.seller.id, kind: input.kind, issuer: input.issuer, referenceLast4: input.referenceLast4, jurisdiction: input.jurisdiction,
          expiresAt: input.expiresOn ? parseDay(input.expiresOn) : null, submittedBy: ctx.userId,
        },
        select: ROW_SELECT,
      });
      await marketAuditTx(tx, "market.credential.submitted", {
        actor: { id: ctx.userId, email: ctx.email }, ip, resource: RESOURCE, resourceId: created.id,
        metadata: { sellerId: ctx.seller.id, isTest: ctx.seller.isTest, kind: input.kind, jurisdiction: input.jurisdiction },
      });
      return created;
    }, TX);
    return credentialView(row, now, tz);
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      throw new MarketRuleError("credential_pending", "You already have one waiting to be checked. We'll let you know when it's done.", 409);
    }
    throw err;
  }
}

// ---- the admin console -----------------------------------------------------------

export const CREDENTIAL_TABS = ["SUBMITTED", "VERIFIED", "CLOSED"] as const;
export type CredentialTab = (typeof CREDENTIAL_TABS)[number];

const ADMIN_SELECT = {
  ...ROW_SELECT,
  seller: { select: { id: true, displayName: true, timezone: true, isTest: true } },
} satisfies Prisma.MarketSellerCredentialSelect;

export interface AdminCredentialView extends CredentialView {
  checkedSource: string | null;
  checkedNote: string | null;
  seller: { id: string; displayName: string; isTest: boolean };
  daysLeft: number | null;
}

export async function listCredentialsForAdmin(query: { tab: CredentialTab; page: number }, now = new Date()) {
  const where: Prisma.MarketSellerCredentialWhereInput =
    query.tab === "CLOSED" ? { status: { in: ["REJECTED", "EXPIRED", "REVOKED"] } } : { status: query.tab };
  const [total, rows, counts] = await Promise.all([
    db.marketSellerCredential.count({ where }),
    db.marketSellerCredential.findMany({
      where,
      orderBy: query.tab === "SUBMITTED" ? [{ createdAt: "asc" }, { id: "asc" }] : query.tab === "VERIFIED" ? [{ expiresAt: "asc" }, { id: "asc" }] : [{ updatedAt: "desc" }, { id: "asc" }],
      skip: (query.page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      select: ADMIN_SELECT,
    }),
    db.marketSellerCredential.groupBy({ by: ["status"], _count: { _all: true } }),
  ]);
  const byStatus: Record<string, number> = {};
  for (const c of counts) byStatus[c.status] = c._count._all;
  const credentials: AdminCredentialView[] = rows.map(({ seller, ...r }) => {
    const tz = safeZone(seller.timezone);
    return {
      ...credentialView(r, now, tz),
      checkedSource: r.checkedSource, checkedNote: r.checkedNote,
      seller: { id: seller.id, displayName: seller.displayName, isTest: seller.isTest },
      daysLeft: r.status === "VERIFIED" && r.expiresAt ? daysUntilExpiry(r.expiresAt, now, tz) : null,
    };
  });
  return { credentials, total, page: query.page, pageSize: PAGE_SIZE, counts: byStatus };
}

/** Live listings in categories that need a credential, whose seller can't show one now. Bookings are never cancelled for this. */
export async function listCredentialAttention(now = new Date()) {
  const categories = await db.marketCategory.findMany({ select: { id: true, name: true, requiresCredential: true, parent: { select: { requiresCredential: true } } } });
  const required = categories.filter((c) => effectiveRequirement(c).length > 0);
  if (required.length === 0) return [];
  const listings = await db.marketListing.findMany({
    where: { status: "APPROVED", categoryId: { in: required.map((c) => c.id) } },
    orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
    take: 500,
    select: {
      id: true, title: true,
      territories: { select: { territory: { select: { state: true } } } },
      category: { select: { name: true, requiresCredential: true, parent: { select: { requiresCredential: true } } } },
      seller: { select: { id: true, displayName: true, timezone: true, credentials: { where: { status: "VERIFIED" }, select: { kind: true, status: true, jurisdiction: true, expiresAt: true, verifiedAt: true } } } },
    },
  });
  const out: { listingId: string; title: string; categoryName: string; sellerId: string; sellerName: string; missing: CredentialKind[] }[] = [];
  for (const l of listings) {
    const missing = missingCredentialKinds({ timezone: l.seller.timezone, credentials: l.seller.credentials }, l.category, now, { states: l.territories.map((t) => t.territory.state) });
    if (missing.length > 0) out.push({ listingId: l.id, title: l.title, categoryName: l.category.name, sellerId: l.seller.id, sellerName: l.seller.displayName, missing });
  }
  return out;
}

/** Records the admin's decision. Verifying needs where they looked and what they saw. */
export async function decideCredential(by: AuditBy, adminId: string, id: string, decision: CredentialDecision): Promise<CredentialView> {
  const policy = await loadCredentialPolicy();
  if (decision.action === "verify" && !policy.open) throw closed(policy);
  const now = new Date();
  const result = await db.$transaction(async (tx) => {
    const row = await tx.marketSellerCredential.findUnique({ where: { id }, select: { ...ROW_SELECT, sellerId: true, seller: { select: { id: true, ownerUserId: true, timezone: true, isTest: true } } } });
    if (!row) throw notFound();
    const tz = safeZone(row.seller.timezone);
    const from: MarketCredentialStatus = decision.action === "revoke" ? "VERIFIED" : "SUBMITTED";
    if (row.status !== from) {
      throw new MarketRuleError("credential_not_" + from.toLowerCase(), decision.action === "revoke" ? "Only a verified credential can be taken off." : "Only a credential that's waiting for a check can be decided.", 409);
    }
    const metadata: Record<string, unknown> = { sellerId: row.sellerId, isTest: row.seller.isTest, kind: row.kind, jurisdiction: row.jurisdiction };
    const data: Prisma.MarketSellerCredentialUpdateManyMutationInput = {};
    let action: string;
    if (decision.action === "verify") {
      if (!policy.open || !policy.kinds.includes(row.kind)) throw new MarketRuleError("credential_kind_closed", "We aren't checking " + lower(row.kind) + " right now.", 409);
      if (await isSellerSelf(adminId, row.sellerId)) throw new MarketRuleError("credential_self", "You can't check a credential for a shop you own or work for. Ask another admin.", 403);
      const problem = expiryProblem(decision.expiresOn, now, tz);
      if (problem) throw new MarketRuleError("credential_invalid", problem, 400);
      Object.assign(data, { status: "VERIFIED", checkedSource: decision.checkedSource, checkedNote: decision.checkedNote, expiresAt: parseDay(decision.expiresOn), verifiedBy: adminId, verifiedAt: now, decidedBy: adminId, decidedAt: now, decisionNote: null });
      action = "market.credential.verified";
      metadata.expiresOn = decision.expiresOn;
      metadata.checkedSource = decision.checkedSource;
    } else {
      Object.assign(data, { status: decision.action === "reject" ? "REJECTED" : "REVOKED", decisionNote: decision.note, decidedBy: adminId, decidedAt: now });
      action = decision.action === "reject" ? "market.credential.rejected" : "market.credential.revoked";
      metadata.reason = decision.note;
    }
    const moved = await tx.marketSellerCredential.updateMany({ where: { id, status: from }, data });
    if (moved.count !== 1) throw changed();
    await marketAuditTx(tx, action, { ...by, resource: RESOURCE, resourceId: id, metadata });
    const fresh = await tx.marketSellerCredential.findUniqueOrThrow({ where: { id }, select: ROW_SELECT });
    return { row, fresh, tz };
  }, TX);
  const notice: CredentialNotice = decision.action === "verify" ? "verified" : decision.action === "reject" ? "rejected" : "revoked";
  await tellSeller(result.row.seller, notice, lower(result.row.kind), decision.action === "verify" ? null : decision.note);
  return credentialView(result.fresh, now, result.tz);
}

// ---- the daily job -----------------------------------------------------------------

export interface SweepReport {
  expired: number;
  warned30: number;
  warned7: number;
  needAttention: number;
  more: boolean;
}

/** True when a newer check already covers what this row covered. Telling the seller it's running out would only confuse them. */
async function alreadyReplaced(row: Row & { sellerId: string }, now: Date, tz: string): Promise<boolean> {
  const others = await db.marketSellerCredential.findMany({ where: { sellerId: row.sellerId, kind: row.kind, status: "VERIFIED", id: { not: row.id } }, select: { kind: true, status: true, jurisdiction: true, expiresAt: true, verifiedAt: true } });
  return isReplaced(row, others, now, tz);
}

/**
 * Marks credentials past their day as EXPIRED and sends the 30 and 7 day reminders, each once. Nothing here is
 * needed for correctness: badges are judged again whenever they're read. It never hides a listing and never
 * cancels a booking; listings that now lack a credential are counted so an admin can look.
 */
export async function runCredentialSweep(opts: { now?: Date; by?: AuditBy | null } = {}): Promise<SweepReport> {
  const now = opts.now ?? new Date();
  const actor = { actor: opts.by?.actor ?? ("system" as const), ip: opts.by?.ip ?? null };
  const rows = await db.marketSellerCredential.findMany({
    where: { status: "VERIFIED", expiresAt: { not: null } },
    orderBy: [{ expiresAt: "asc" }, { id: "asc" }],
    take: SWEEP_LIMIT + 1,
    select: { ...ROW_SELECT, sellerId: true, expiryWarned30At: true, expiryWarned7At: true, seller: { select: { id: true, ownerUserId: true, timezone: true, isTest: true } } },
  });
  const report: SweepReport = { expired: 0, warned30: 0, warned7: 0, needAttention: 0, more: rows.length > SWEEP_LIMIT };
  for (const row of rows.slice(0, SWEEP_LIMIT)) {
    const tz = safeZone(row.seller.timezone);
    const what = lower(row.kind);
    if (isExpired(row, now, tz)) {
      const done = await db.$transaction(async (tx) => {
        const moved = await tx.marketSellerCredential.updateMany({ where: { id: row.id, status: "VERIFIED" }, data: { status: "EXPIRED" } });
        if (moved.count !== 1) return false;
        await marketAuditTx(tx, "market.credential.expired", {
          ...actor, resource: RESOURCE, resourceId: row.id,
          metadata: { sellerId: row.sellerId, isTest: row.seller.isTest, kind: row.kind, jurisdiction: row.jurisdiction, expiredOn: row.expiresAt ? expiryDay(row.expiresAt) : null, at: localDay(now, tz) },
        });
        return true;
      }, TX);
      if (done) {
        report.expired++;
        if (!(await alreadyReplaced(row, now, tz))) await tellSeller(row.seller, "expired", what, null);
      }
      continue;
    }
    const due = reminderDue(row, now, tz);
    // Not marked as sent, so the reminder still goes out if the newer one is taken off.
    if (due === null || (await alreadyReplaced(row, now, tz))) continue;
    const claimed = await db.marketSellerCredential.updateMany({
      where: { id: row.id, status: "VERIFIED", ...(due === 30 ? { expiryWarned30At: null } : { expiryWarned7At: null }) },
      data: due === 30 ? { expiryWarned30At: now } : { expiryWarned7At: now },
    });
    if (claimed.count !== 1) continue;
    if (due === 30) report.warned30++;
    else report.warned7++;
    await tellSeller(row.seller, due === 30 ? "expiring_30" : "expiring_7", what, null);
  }
  report.needAttention = (await listCredentialAttention(now)).length;
  return report;
}

// ---- badges on the public pages -----------------------------------------------------

type BadgeClient = Pick<typeof db, "marketSellerCredential">;

/** The badges for one seller. Empty until credentials are open, and only ever current, checked records. */
export async function loadSellerBadges(sellerId: string, tz: string, listing?: { states: string[]; unknownAreas: number }, now = new Date(), client: BadgeClient = db): Promise<Badge[]> {
  const policy = await loadCredentialPolicy();
  if (!policy.open || policy.kinds.length === 0) return [];
  const credentials = await client.marketSellerCredential.findMany({
    where: { sellerId, status: "VERIFIED", kind: { in: policy.kinds as MarketCredentialKind[] } },
    select: { kind: true, status: true, jurisdiction: true, expiresAt: true, verifiedAt: true },
  });
  return buildBadges(credentials, now, tz, { allowedKinds: policy.kinds, listing });
}
