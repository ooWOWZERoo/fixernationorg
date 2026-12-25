// The category tree: add, change, reorder and delete. Admins only; the handlers check the role.
// Every change takes one lock, so two admins sorting or moving categories at once can't
// leave the tree out of step, and writes its audit row in the same transaction.
import { Prisma, type MarketCategory } from "@prisma/client";
import { db } from "@/lib/db";
import { marketAuditTx, type AuditBy } from "./audit-row";
import { closedKinds } from "./credential-policy";
import { KIND_LABEL, parseRequirement, requirementJson, type CredentialKind } from "./credential-rules";
import { categoryNameProblem, deleteProblem, parentProblem, reorderProblem, taxCodeProblem } from "./category-rules";
import { MarketRuleError } from "./errors";
import { freeCategorySlug } from "./listings";
import { slugProblem } from "./seller-rules";

const TX = { timeout: 20_000, maxWait: 10_000 };
const RESOURCE = "MarketCategory";
const lock = (tx: Prisma.TransactionClient) => tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${"market-categories"}))`;
const notFound = () => new MarketRuleError("category_not_found", "That category doesn't exist.", 404);
const bad = (code: string, message: string, status = 400) => new MarketRuleError(code, message, status);
const slugTaken = () => bad("slug_taken", "Another category already uses that web address.", 409);
const superOnly = () => bad("tax_code_super_admin", "Only a Super Admin can change a tax code.", 403);

export interface CategoryRow extends MarketCategory {
  listingCount: number;
  childCount: number;
}

export async function listCategories(): Promise<CategoryRow[]> {
  const rows = await db.marketCategory.findMany({
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }, { id: "asc" }],
    include: { _count: { select: { listings: true, children: true } } },
  });
  return rows.map(({ _count, ...c }) => ({ ...c, listingCount: _count.listings, childCount: _count.children }));
}

export interface CategoryInput {
  name: string;
  slug?: string;
  parentId?: string | null;
  active?: boolean;
  /** Super Admin only. Null clears it. */
  taxCode?: string | null;
  /** Super Admin only. The credentials a seller must show to list here; null or empty asks for none. */
  requiresCredential?: CredentialKind[] | null;
}

async function nextSortOrder(tx: Prisma.TransactionClient, parentId: string | null): Promise<number> {
  const top = await tx.marketCategory.aggregate({ where: { parentId }, _max: { sortOrder: true } });
  return (top._max.sortOrder ?? -1) + 1;
}

async function checkParent(tx: Prisma.TransactionClient, id: string | undefined, parentId: string | null): Promise<void> {
  const parent = parentId === null ? null : await tx.marketCategory.findUnique({ where: { id: parentId }, select: { id: true, parentId: true } });
  if (parentId !== null && !parent) throw bad("parent_not_found", "Pick a parent category from the list.");
  const childCount = id === undefined ? 0 : await tx.marketCategory.count({ where: { parentId: id } });
  const problem = parentProblem({ id, parent, childCount });
  if (problem) throw bad("parent_invalid", problem);
}

function checkTaxCode(code: string | null | undefined, isSuper: boolean): void {
  if (code === undefined) return;
  if (!isSuper) throw superOnly();
  if (code !== null) {
    const problem = taxCodeProblem(code);
    if (problem) throw bad("tax_code_invalid", problem);
  }
}

function checkRequirement(kinds: CredentialKind[] | null | undefined, isSuper: boolean): void {
  if (kinds !== undefined && !isSuper) throw bad("credential_super_admin", "Only a Super Admin can change which credentials a category needs.", 403);
}

/** Sellers can't send a kind the owner hasn't opened, so asking for one would shut everybody out of the category. */
async function checkKindsOpen(tx: Prisma.TransactionClient, added: CredentialKind[]): Promise<void> {
  const closed = await closedKinds(added, tx);
  if (closed.length === 0) return;
  const what = closed.map((k) => KIND_LABEL[k].toLowerCase()).join(" and ");
  throw bad("credential_checking_closed", "Sellers can't send a " + what + " yet, so nobody could list here. Set the badge types and expiry rule under Policy first.", 409);
}

async function guardSlug<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") throw slugTaken();
    throw err;
  }
}

export async function createCategory(by: AuditBy, input: CategoryInput, isSuper: boolean): Promise<CategoryRow> {
  const nameProblem = categoryNameProblem(input.name);
  if (nameProblem) throw bad("name_invalid", nameProblem);
  if (input.slug !== undefined) {
    const problem = slugProblem(input.slug);
    if (problem) throw bad("slug_invalid", problem);
  }
  checkTaxCode(input.taxCode, isSuper);
  checkRequirement(input.requiresCredential, isSuper);
  const name = input.name.trim();
  const parentId = input.parentId ?? null;
  const created = await guardSlug(() =>
    db.$transaction(async (tx) => {
      await lock(tx);
      await checkParent(tx, undefined, parentId);
      await checkKindsOpen(tx, input.requiresCredential ?? []);
      const row = await tx.marketCategory.create({
        data: {
          name, parentId, slug: input.slug ?? (await freeCategorySlug(name, tx)), active: input.active ?? true,
          taxCode: input.taxCode ?? null, requiresCredential: requirementJson(input.requiresCredential ?? []) ?? Prisma.DbNull, sortOrder: await nextSortOrder(tx, parentId),
        },
      });
      await marketAuditTx(tx, "market.category.created", { ...by, resource: RESOURCE, resourceId: row.id, metadata: { label: row.name, slug: row.slug, parentId, active: row.active, hasTaxCode: row.taxCode !== null } });
      return row;
    }, TX),
  );
  return { ...created, listingCount: 0, childCount: 0 };
}

export async function updateCategory(by: AuditBy, id: string, patch: Partial<CategoryInput>, isSuper: boolean): Promise<CategoryRow> {
  if (patch.name !== undefined) {
    const problem = categoryNameProblem(patch.name);
    if (problem) throw bad("name_invalid", problem);
  }
  if (patch.slug !== undefined) {
    const problem = slugProblem(patch.slug);
    if (problem) throw bad("slug_invalid", problem);
  }
  checkTaxCode(patch.taxCode, isSuper);
  checkRequirement(patch.requiresCredential, isSuper);
  await guardSlug(() =>
    db.$transaction(async (tx) => {
      await lock(tx);
      const before = await tx.marketCategory.findUnique({ where: { id } });
      if (!before) throw notFound();
      const data: Prisma.MarketCategoryUncheckedUpdateInput = {};
      const fields: string[] = [];
      const set = <K extends keyof MarketCategory>(key: K, value: MarketCategory[K] | undefined) => {
        if (value !== undefined && value !== before[key]) {
          (data as Record<string, unknown>)[key] = value;
          fields.push(key);
        }
      };
      set("name", patch.name?.trim());
      set("slug", patch.slug);
      set("active", patch.active);
      set("taxCode", patch.taxCode);
      const needs = patch.requiresCredential === undefined ? undefined : requirementJson(patch.requiresCredential ?? []);
      if (needs !== undefined && JSON.stringify(needs) !== JSON.stringify(before.requiresCredential ?? null)) {
        const had = parseRequirement(before.requiresCredential);
        await checkKindsOpen(tx, (needs?.kinds ?? []).filter((k) => !had.includes(k)));
        data.requiresCredential = needs ?? Prisma.DbNull;
        fields.push("requiresCredential");
      }
      if (patch.parentId !== undefined && patch.parentId !== before.parentId) {
        await checkParent(tx, id, patch.parentId);
        data.parentId = patch.parentId;
        data.sortOrder = await nextSortOrder(tx, patch.parentId);
        fields.push("parentId");
      }
      if (fields.length === 0) return;
      await tx.marketCategory.update({ where: { id }, data });
      const metadata: Record<string, unknown> = { label: patch.name?.trim() ?? before.name, slug: patch.slug ?? before.slug, fields };
      if (fields.includes("active")) {
        metadata.activeFrom = before.active;
        metadata.activeTo = patch.active;
        // Hiding a category only hides; this counts what drops out of search so the record shows the effect.
        metadata.liveListings = await tx.marketListing.count({ where: { status: "APPROVED", OR: [{ categoryId: id }, { category: { parentId: id } }] } });
      }
      if (fields.includes("parentId")) {
        metadata.parentFrom = before.parentId;
        metadata.parentTo = patch.parentId;
      }
      if (fields.includes("taxCode")) metadata.taxCodeChanged = true;
      if (fields.includes("requiresCredential")) {
        metadata.requiresFrom = (before.requiresCredential as { kinds?: string[] } | null)?.kinds ?? [];
        metadata.requiresTo = requirementJson(patch.requiresCredential ?? [])?.kinds ?? [];
      }
      await marketAuditTx(tx, "market.category.updated", { ...by, resource: RESOURCE, resourceId: id, metadata });
    }, TX),
  );
  const row = (await listCategories()).find((c) => c.id === id);
  if (!row) throw notFound();
  return row;
}

/** Only an empty category goes. Anything with listings, subcategories or terms attached is turned off instead. */
export async function deleteCategory(by: AuditBy, id: string): Promise<void> {
  await db.$transaction(async (tx) => {
    await lock(tx);
    const row = await tx.marketCategory.findUnique({ where: { id } });
    if (!row) throw notFound();
    const [listingCount, childCount, termsCount] = await Promise.all([
      tx.marketListing.count({ where: { categoryId: id } }),
      tx.marketCategory.count({ where: { parentId: id } }),
      tx.commercialTerms.count({ where: { scope: "CATEGORY", scopeRef: id } }),
    ]);
    const problem = deleteProblem({ listingCount, childCount, termsCount });
    if (problem) throw new MarketRuleError("category_in_use", problem, 409);
    await tx.marketCategory.delete({ where: { id } });
    await marketAuditTx(tx, "market.category.deleted", { ...by, resource: RESOURCE, resourceId: id, metadata: { label: row.name, slug: row.slug, parentId: row.parentId } });
  }, TX);
}

/** Sets the order of one group of siblings. `ids` must be exactly the categories in that group. */
export async function reorderCategories(by: AuditBy, parentId: string | null, ids: string[]): Promise<CategoryRow[]> {
  await db.$transaction(async (tx) => {
    await lock(tx);
    const current = await tx.marketCategory.findMany({ where: { parentId }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }, { id: "asc" }], select: { id: true, sortOrder: true } });
    const problem = reorderProblem(current.map((c) => c.id), ids);
    if (problem) throw bad("order_changed", problem, 409);
    const before = new Map(current.map((c) => [c.id, c.sortOrder]));
    let moved = 0;
    for (const [index, id] of ids.entries()) {
      if (before.get(id) === index) continue;
      await tx.marketCategory.update({ where: { id }, data: { sortOrder: index } });
      moved++;
    }
    if (moved > 0) await marketAuditTx(tx, "market.category.reordered", { ...by, resource: RESOURCE, resourceId: parentId, metadata: { parentId, count: ids.length, moved } });
  }, TX);
  return listCategories();
}
