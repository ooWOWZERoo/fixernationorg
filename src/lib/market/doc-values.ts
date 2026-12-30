import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { marketAuditTx, type AuditBy } from "./audit-row";
import { DOC_VALUE_KEYS, docValueDef, docValueKey, docValueStates, fillDocument, findTokens, isDocValueKey, parseDocValue, unfilledMessage, type DocValueKey, type DocValueState } from "./doc-values-core";
import { MarketRuleError } from "./errors";
import type { PolicyActor } from "./policy";

type Reader = Pick<Prisma.TransactionClient, "setting">;

const readRows = (keys: readonly DocValueKey[], client: Reader) =>
  client.setting.findMany({ where: { key: { in: keys.map(docValueKey) } }, select: { key: true, value: true } });

/** Every document value and whether it's set, for the admin page. */
export async function loadDocValueStates(client: Reader = db): Promise<DocValueState[]> {
  return docValueStates(await readRows(DOC_VALUE_KEYS, client));
}

/** The text with every marker replaced by its saved value, read in the caller's transaction. Throws, naming whatever isn't set. */
export async function resolveDocumentBody(body: string, tx: Reader): Promise<{ body: string; used: Partial<Record<DocValueKey, string>> }> {
  const keys = findTokens(body).filter(isDocValueKey);
  const filled = fillDocument(body, keys.length > 0 ? await readRows(keys, tx) : []);
  if (!filled.ok) throw new MarketRuleError("doc_values_missing", unfilledMessage(filled.missing, filled.unknown), 400);
  return filled;
}

/**
 * Sets one value, or clears it with null. Super Admin only, and the audit row commits
 * with the change or neither does. Documents already saved keep the text they have.
 * Returns whether anything changed.
 */
export async function changeDocValue(key: DocValueKey, value: string | null, by: AuditBy & { actor: PolicyActor }): Promise<boolean> {
  if (by.actor.adminRole !== "SUPER_ADMIN") throw new MarketRuleError("doc_value_super_admin_only", "Only a Super Admin can change a document value.", 403);
  let stored: string | null = null;
  if (value !== null) {
    const parsed = parseDocValue(key, value);
    if (!parsed.ok) throw new MarketRuleError("doc_value_invalid", parsed.problem, 400);
    stored = parsed.stored;
  }
  const row = docValueKey(key);
  return db.$transaction(async (tx) => {
    const previous = (await tx.setting.findUnique({ where: { key: row } }))?.value ?? null;
    if (previous === stored) return false;
    if (stored === null) await tx.setting.delete({ where: { key: row } });
    else await tx.setting.upsert({ where: { key: row }, create: { key: row, value: stored }, update: { value: stored } });
    // For the legal notice address, only whether it was set before and after.
    const shown = (v: string | null) => (v !== null && docValueDef(key).keepOutOfAudit ? "(not recorded)" : v);
    await marketAuditTx(tx, "market.docvalue.changed", {
      actor: { id: by.actor.id, email: by.actor.email },
      ip: by.ip,
      resource: "MarketDocValue",
      resourceId: row,
      metadata: { key: row, from: shown(previous), to: shown(stored) },
    });
    return true;
  });
}
