// Rehearsal: reads the two lists, decides who may check out, and saves changes to the lists.
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { marketAudit } from "./audit";
import { marketAuditTx, type AuditBy } from "./audit-row";
import { normalizeMarketCartItems } from "./cart-core";
import { BuyerError, MarketRuleError } from "./errors";
import { getMarketFlags, marketEnv } from "./flags";
import { isRehearsalActiveFor } from "./flags-core";
import {
  CHECKOUT_NOT_OPEN, REHEARSAL_LISTS, decideCheckout, normalizeEmail, parseRehearsalList, readRehearsalList, rehearsalListKey,
  type RehearsalDecision, type RehearsalList, type RehearsalLists,
} from "./rehearsal-core";

type Reader = Pick<Prisma.TransactionClient, "setting">;

/** Read fresh every time, so taking someone off a list works at once. */
export async function loadRehearsalLists(client: Reader = db): Promise<RehearsalLists> {
  const rows = await client.setting.findMany({ where: { key: { in: REHEARSAL_LISTS.map(rehearsalListKey) } }, select: { key: true, value: true } });
  const value = (list: RehearsalList) => readRehearsalList(list, rows.find((r) => r.key === rehearsalListKey(list))?.value);
  return { buyerEmails: value("buyerEmails"), sellerIds: value("sellerIds") };
}

export async function isRehearsalActive(): Promise<boolean> {
  return isRehearsalActiveFor(await getMarketFlags(), marketEnv());
}

/** The sellers behind a cart. Ids and options we don't know are left out: the quote refuses those. */
export async function cartSellerIds(items: unknown): Promise<string[]> {
  const variantIds = (normalizeMarketCartItems(items) ?? []).map((i) => i.variantId);
  const rows = await db.marketListingVariant.findMany({ where: { id: { in: variantIds } }, select: { listing: { select: { sellerId: true } } } });
  return [...new Set(rows.map((r) => r.listing.sellerId))];
}

/** Null when rehearsal has no say: checkout is open to everyone, or closed to everyone. */
export async function rehearsalDecision(buyerId: string | null, sellerIds?: readonly string[]): Promise<RehearsalDecision | null> {
  const [flags, env] = [await getMarketFlags(), marketEnv()];
  if (!isRehearsalActiveFor(flags, env)) return null;
  const [lists, buyer] = await Promise.all([
    loadRehearsalLists(),
    buyerId ? db.user.findUnique({ where: { id: buyerId }, select: { email: true, emailVerified: true } }) : null,
  ]);
  return decideCheckout({ flags, env, lists, buyer, sellerIds });
}

/**
 * Stops a checkout that rehearsal doesn't allow, and keeps the try in the audit log with ids only.
 * Returns true when this is a rehearsal checkout. Call it outside a transaction, or the row is lost with it.
 */
export async function requireRehearsal(a: { buyerId: string; ip: string | null; sellerIds?: () => Promise<string[]> }): Promise<boolean> {
  if (!(await isRehearsalActive())) return false;
  const sellerIds = await a.sellerIds?.();
  const decision = await rehearsalDecision(a.buyerId, sellerIds);
  if (decision === null) return false;
  if (decision.allowed) return true;
  await marketAudit("market.rehearsal.refused", {
    actor: { id: a.buyerId }, ip: a.ip, resource: "MarketCheckout", metadata: { reason: decision.reason, buyerId: a.buyerId, ...(sellerIds ? { sellerIds } : {}) },
  });
  throw new BuyerError("checkout_not_open", CHECKOUT_NOT_OPEN, 403);
}

// ---- The admin page ----

export interface RehearsalView {
  buyers: { email: string; state: "ready" | "no_account" | "not_verified" }[];
  sellers: { id: string; name: string | null; status: string | null }[];
}

/** Accounts by lowercase email. Older accounts may have been saved with capitals. */
async function accountsFor(emails: readonly string[], client: Pick<Prisma.TransactionClient, "user">) {
  const rows = emails.length === 0 ? [] : await client.user.findMany({ where: { OR: emails.map((email) => ({ email: { equals: email, mode: "insensitive" as const } })) }, select: { id: true, email: true, emailVerified: true } });
  // The database match treats _ as a wildcard, so compare again here.
  return new Map(emails.map((email) => [email, rows.filter((r) => normalizeEmail(r.email) === email)]));
}

export async function loadRehearsalView(): Promise<RehearsalView> {
  const lists = await loadRehearsalLists();
  const [accounts, sellers] = await Promise.all([
    accountsFor(lists.buyerEmails, db),
    db.seller.findMany({ where: { id: { in: lists.sellerIds } }, select: { id: true, displayName: true, status: true } }),
  ]);
  return {
    buyers: lists.buyerEmails.map((email) => {
      const own = accounts.get(email) ?? [];
      return { email, state: own.length === 0 ? "no_account" : own.some((u) => u.emailVerified) ? "ready" : "not_verified" };
    }),
    sellers: lists.sellerIds.map((id) => {
      const s = sellers.find((x) => x.id === id);
      return { id, name: s?.displayName ?? null, status: s?.status ?? null };
    }),
  };
}

/**
 * Replaces one list. Super Admin only, and the audit row commits with the change or neither does.
 * The row has account ids in place of the emails, and counts the addresses that have no account.
 */
export async function changeRehearsalList(list: RehearsalList, raw: readonly string[], by: AuditBy & { actor: { adminRole: string | null | undefined } }): Promise<boolean> {
  if (by.actor.adminRole !== "SUPER_ADMIN") throw new MarketRuleError("rehearsal_super_admin_only", "Only a Super Admin can change who's in the rehearsal.", 403);
  const parsed = parseRehearsalList(list, raw);
  if (!parsed.ok) throw new MarketRuleError("rehearsal_list_invalid", parsed.problem, 400);
  const { values } = parsed;
  const key = rehearsalListKey(list);
  return db.$transaction(async (tx) => {
    if (list === "sellerIds") {
      const known = await tx.seller.findMany({ where: { id: { in: values } }, select: { id: true, displayName: true, isTest: true } });
      const missing = values.find((id) => !known.some((s) => s.id === id));
      if (missing) throw new MarketRuleError("rehearsal_seller_unknown", "There's no seller with the id " + missing + " on this site.", 400);
      const test = known.find((s) => s.isTest);
      if (test) throw new MarketRuleError("rehearsal_seller_test", test.displayName + " is a test seller, so they can't be in the rehearsal.", 400);
    }
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${key}))`;
    const stored = (await tx.setting.findUnique({ where: { key } }))?.value ?? null;
    const value = JSON.stringify(values);
    if (stored === value || (stored === null && values.length === 0)) return false;
    const previous = readRehearsalList(list, stored);
    await tx.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
    let metadata: Record<string, unknown> = { key, from: previous, to: values };
    if (list === "buyerEmails") {
      const accounts = await accountsFor([...new Set([...previous, ...values])], tx);
      const ids = (emails: string[]) => emails.flatMap((e) => (accounts.get(e) ?? []).map((u) => u.id));
      const without = (emails: string[]) => emails.filter((e) => (accounts.get(e) ?? []).length === 0).length;
      metadata = { key, from: ids(previous), to: ids(values), fromCount: previous.length, toCount: values.length, fromWithoutAccount: without(previous), toWithoutAccount: without(values) };
    }
    await marketAuditTx(tx, "market.rehearsal.list_changed", { actor: { id: by.actor.id, email: by.actor.email }, ip: by.ip, resource: "MarketRehearsal", resourceId: key, metadata });
    return true;
  });
}
