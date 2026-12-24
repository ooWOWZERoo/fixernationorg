import { createHash } from "crypto";
import type { MarketDocKind, MarketDocument } from "@prisma/client";
import { db } from "@/lib/db";
import { MarketRuleError } from "./errors";

export function hashDocumentBody(body: string): string {
  return createHash("sha256").update(body, "utf8").digest("hex");
}

const lockKey = (kind: MarketDocKind) => "market-document:" + kind;

export async function createDocumentDraft(input: { kind: MarketDocKind; title: string; body: string }, createdBy: string): Promise<MarketDocument> {
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${lockKey(input.kind)}))`;
    const latest = await tx.marketDocument.aggregate({ where: { kind: input.kind }, _max: { version: true } });
    return tx.marketDocument.create({
      data: { ...input, version: (latest._max.version ?? 0) + 1, bodyHash: hashDocumentBody(input.body), createdBy },
    });
  });
}

/** Publishes a draft and retires the version it replaces, so one version per kind is ever current. */
export async function publishDocument(id: string): Promise<{ document: MarketDocument; retiredVersions: number[] }> {
  const target = await db.marketDocument.findUnique({ where: { id }, select: { kind: true } });
  if (!target) throw new MarketRuleError("document_not_found", "That document doesn't exist.", 404);
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${lockKey(target.kind)}))`;
    const draft = await tx.marketDocument.findUniqueOrThrow({ where: { id } });
    if (draft.status !== "DRAFT") throw new MarketRuleError("document_not_draft", "Only a draft can be published.");
    const current = await tx.marketDocument.findMany({ where: { kind: draft.kind, status: "PUBLISHED" }, select: { id: true, version: true } });
    if (current.some((d) => d.version > draft.version)) {
      throw new MarketRuleError("document_outdated", "A newer version is already published. Save this text as a new draft first.");
    }
    await tx.marketDocument.updateMany({ where: { id: { in: current.map((d) => d.id) }, status: "PUBLISHED" }, data: { status: "RETIRED" } });
    const document = await tx.marketDocument.update({
      where: { id },
      data: { status: "PUBLISHED", publishedAt: new Date(), bodyHash: hashDocumentBody(draft.body) },
    });
    return { document, retiredVersions: current.map((d) => d.version) };
  });
}
