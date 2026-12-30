import { createHash } from "crypto";
import type { MarketDocKind, MarketDocument, MarketDocumentAcceptance, Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { marketAuditTx, type AuditBy } from "./audit-row";
import { resolveDocumentBody } from "./doc-values";
import { auditableValues, hasUnfilledPlaceholder } from "./doc-values-core";
import { isDraftLabelled } from "./draft-label";
import { BuyerError, MarketRuleError } from "./errors";
import { marketEnv } from "./flags";
import { isProduction } from "./flags-core";

export function hashDocumentBody(body: string): string {
  return createHash("sha256").update(body, "utf8").digest("hex");
}

const lockKey = (kind: MarketDocKind) => "market-document:" + kind;

/**
 * Saves a new draft version. Every {{marker}} is replaced by its saved value first, so the
 * text that's stored, hashed and later signed is final. Refused while a value is missing.
 * The audit entry says which values went in, and commits with the draft.
 */
export async function createDocumentDraft(input: { kind: MarketDocKind; title: string; body: string }, by: AuditBy & { actor: { id: string } }): Promise<MarketDocument> {
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${lockKey(input.kind)}))`;
    const { body, used } = await resolveDocumentBody(input.body, tx);
    const latest = await tx.marketDocument.aggregate({ where: { kind: input.kind }, _max: { version: true } });
    const document = await tx.marketDocument.create({
      data: { ...input, body, version: (latest._max.version ?? 0) + 1, bodyHash: hashDocumentBody(body), createdBy: by.actor.id },
    });
    await marketAuditTx(tx, "market.document.drafted", {
      ...by, resource: "MarketDocument", resourceId: document.id,
      metadata: { kind: document.kind, version: document.version, bodyHash: document.bodyHash, values: auditableValues(used) },
    });
    return document;
  });
}

/** Publishes a draft and retires the version it replaces, so one version per kind is ever current. Audited in the same transaction. */
export async function publishDocument(id: string, by: AuditBy): Promise<{ document: MarketDocument; retiredVersions: number[] }> {
  const target = await db.marketDocument.findUnique({ where: { id }, select: { kind: true } });
  if (!target) throw new MarketRuleError("document_not_found", "That document doesn't exist.", 404);
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${lockKey(target.kind)}))`;
    const draft = await tx.marketDocument.findUniqueOrThrow({ where: { id } });
    if (draft.status !== "DRAFT") throw new MarketRuleError("document_not_draft", "Only a draft can be published.");
    if (isProduction(marketEnv()) && (hasUnfilledPlaceholder(draft.body) || hasUnfilledPlaceholder(draft.title))) {
      throw new MarketRuleError("document_unfilled", "This draft still has blanks to fill in: look for \"[OWNER TO FILL\" or \"{{\". Save the finished text as a new draft first.");
    }
    // Production would treat a draft-labelled text as unusable, so publishing one would retire the good version and leave nothing in its place.
    if (isProduction(marketEnv()) && (isDraftLabelled(draft.body) || isDraftLabelled(draft.title))) {
      throw new MarketRuleError("document_draft_label", "This text is still labelled as a draft. Production won't use it, so it can't be published there. Remove the draft label, save it as a new draft, and publish that.");
    }
    const current = await tx.marketDocument.findMany({ where: { kind: draft.kind, status: "PUBLISHED" }, select: { id: true, version: true } });
    if (current.some((d) => d.version > draft.version)) {
      throw new MarketRuleError("document_outdated", "A newer version is already published. Save this text as a new draft first.");
    }
    await tx.marketDocument.updateMany({ where: { id: { in: current.map((d) => d.id) }, status: "PUBLISHED" }, data: { status: "RETIRED" } });
    const document = await tx.marketDocument.update({
      where: { id },
      data: { status: "PUBLISHED", publishedAt: new Date(), bodyHash: hashDocumentBody(draft.body) },
    });
    const retiredVersions = current.map((d) => d.version);
    await marketAuditTx(tx, "market.document.published", {
      ...by, resource: "MarketDocument", resourceId: document.id,
      metadata: { kind: document.kind, version: document.version, bodyHash: document.bodyHash, retiredVersions },
    });
    return { document, retiredVersions };
  });
}

export function latestSellerAgreement(): Promise<MarketDocument | null> {
  return db.marketDocument.findFirst({ where: { kind: "SELLER_AGREEMENT", status: "PUBLISHED" }, orderBy: { version: "desc" } });
}

export interface AgreementSignature {
  documentId: string;
  /** Hash of the text the signer was shown. */
  bodyHash: string;
  typedName: string;
  userId: string;
  sellerId: string;
  isTest: boolean;
  ip: string | null;
  userAgent: string | null;
}

/**
 * Records a signature on the current seller agreement. Shares the publishing
 * lock, so nobody can sign a version while it is being replaced. Signing twice
 * keeps the first signature. The audit entry commits with the signature.
 */
export async function acceptSellerAgreement(sig: AgreementSignature, by: AuditBy): Promise<{ document: MarketDocument; acceptance: MarketDocumentAcceptance; created: boolean }> {
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${lockKey("SELLER_AGREEMENT")}))`;
    const document = await tx.marketDocument.findFirst({ where: { kind: "SELLER_AGREEMENT", status: "PUBLISHED" }, orderBy: { version: "desc" } });
    if (!document || document.id !== sig.documentId || document.bodyHash !== sig.bodyHash || hashDocumentBody(document.body) !== sig.bodyHash) {
      throw new MarketRuleError("agreement_changed", "The agreement changed while you had it open. Reload the page and read the current version.");
    }
    const where = { documentId: document.id, userId: sig.userId, sellerId: sig.sellerId };
    const existing = await tx.marketDocumentAcceptance.findUnique({ where: { documentId_userId_sellerId: where } });
    const acceptance = existing ?? (await tx.marketDocumentAcceptance.create({
      data: { ...where, typedName: sig.typedName, ip: sig.ip, userAgent: sig.userAgent, bodyHash: document.bodyHash },
    }));
    const { count } = await tx.seller.updateMany({
      where: { id: sig.sellerId, status: { in: ["DRAFT", "ACTIVE"] } },
      data: { agreementAcceptedVersion: document.version },
    });
    if (count === 0) throw new MarketRuleError("seller_not_open", "This seller account can't sign an agreement right now.", 403);
    if (!existing) {
      await marketAuditTx(tx, "market.agreement.accepted", {
        ...by, resource: "Seller", resourceId: sig.sellerId,
        metadata: { documentId: document.id, version: document.version, bodyHash: document.bodyHash, draftText: isDraftLabelled(document.body), isTest: sig.isTest },
      });
    }
    return { document, acceptance, created: !existing };
  });
}

export function latestBuyerTerms(client: Pick<Prisma.TransactionClient, "marketDocument"> = db): Promise<MarketDocument | null> {
  return client.marketDocument.findFirst({ where: { kind: "BUYER_TERMS", status: "PUBLISHED" }, orderBy: { version: "desc" } });
}

/** Text marked as a draft is fine for trying things out, never on the production site. */
export function documentUsable(doc: Pick<MarketDocument, "title" | "body"> | null): boolean {
  return doc !== null && !(isProduction(marketEnv()) && (isDraftLabelled(doc.body) || isDraftLabelled(doc.title)));
}
export const buyerTermsUsable = documentUsable;

/** The buyer protection text people can see, under the same draft rule. Null hides every mention of buyer protection. */
export async function latestProtection(client: Pick<Prisma.TransactionClient, "marketDocument"> = db): Promise<MarketDocument | null> {
  const doc = await client.marketDocument.findFirst({ where: { kind: "BUYER_PROTECTION", status: "PUBLISHED" }, orderBy: { version: "desc" } });
  return documentUsable(doc) ? doc : null;
}

/** The Prohibited Items Policy people can see, under the same draft rule. Nobody has to accept it. */
export async function latestProhibitedPolicy(): Promise<MarketDocument | null> {
  const doc = await db.marketDocument.findFirst({ where: { kind: "PROHIBITED_ITEMS", status: "PUBLISHED" }, orderBy: { version: "desc" } });
  return documentUsable(doc) ? doc : null;
}

export interface BuyerAcceptance {
  documentId: string;
  /** Hash of the text the buyer was shown. */
  bodyHash: string;
  userId: string;
  orderId: string;
  ip: string | null;
  userAgent: string | null;
}

/**
 * Records that the buyer agreed to the current terms for one order, and puts the
 * version on that order. Runs in the transaction that creates the order. The
 * shared lock lets buyers check out side by side while keeping a new version from
 * being published halfway through.
 */
export async function acceptBuyerTerms(tx: Prisma.TransactionClient, a: BuyerAcceptance, by: AuditBy): Promise<MarketDocument> {
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock_shared(hashtext(${lockKey("BUYER_TERMS")}))`;
  const document = await latestBuyerTerms(tx);
  if (!document || !buyerTermsUsable(document)) throw new BuyerError("terms_unavailable", "Checkout isn't open yet. The buyer terms aren't ready.", 503);
  if (document.id !== a.documentId || document.bodyHash !== a.bodyHash || hashDocumentBody(document.body) !== a.bodyHash) {
    throw new BuyerError("terms_changed", "The buyer terms changed while you had this page open. Reload it and read the current version.");
  }
  await tx.marketDocumentAcceptance.create({
    data: { documentId: document.id, userId: a.userId, orderId: a.orderId, ip: a.ip, userAgent: a.userAgent, bodyHash: document.bodyHash },
  });
  await tx.marketOrder.update({ where: { id: a.orderId }, data: { buyerTermsVersion: document.version } });
  await marketAuditTx(tx, "market.buyer_terms.accepted", {
    ...by, resource: "MarketOrder", resourceId: a.orderId,
    metadata: { documentId: document.id, version: document.version, bodyHash: document.bodyHash, draftText: isDraftLabelled(document.body) },
  });
  return document;
}
