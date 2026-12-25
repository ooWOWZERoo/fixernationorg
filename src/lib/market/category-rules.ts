// Rules for the category tree. Pure: no imports.

export const MAX_CATEGORY_DEPTH = 2;
export const MAX_CATEGORY_NAME = 60;
/** Stripe Tax product codes look like txcd_10000000. */
const TAX_CODE = /^txcd_\d{8}$/;

export function categoryNameProblem(name: string): string | null {
  const text = name.trim();
  if (text === "") return "Enter a name for the category.";
  if (text.length > MAX_CATEGORY_NAME) return "Keep the name to " + MAX_CATEGORY_NAME + " characters.";
  return null;
}

export function taxCodeProblem(code: string): string | null {
  return TAX_CODE.test(code) ? null : "A tax code looks like txcd_10000000.";
}

export interface ParentCheck {
  /** The category being saved. Absent for a new one. */
  id?: string;
  /** The chosen parent, or null for a top-level category. */
  parent: { id: string; parentId: string | null } | null;
  /** How many categories already sit under the one being saved. */
  childCount: number;
}

/** The tree is at most two levels: a category under a category can't have its own children. */
export function parentProblem(c: ParentCheck): string | null {
  if (c.parent === null) return null;
  if (c.id !== undefined && c.parent.id === c.id) return "A category can't sit under itself.";
  if (c.parent.parentId !== null) return "Categories go two levels deep. Pick a top-level category as the parent.";
  if (c.childCount > 0) return "This category has its own subcategories, so it has to stay at the top level.";
  return null;
}

/** Returns a message when the category can't be deleted, otherwise null. Turning it off is always possible. */
export function deleteProblem(c: { listingCount: number; childCount: number; termsCount: number }): string | null {
  if (c.listingCount > 0) return "This category has listings, so it can't be deleted. Turn it off instead. Its listings stay as they are and drop out of search.";
  if (c.childCount > 0) return "This category has subcategories. Move or delete those first, or turn it off instead.";
  if (c.termsCount > 0) return "Commercial terms point at this category. Turn it off instead.";
  return null;
}

/** The siblings in their new order must be exactly the siblings that exist now. */
export function reorderProblem(current: readonly string[], requested: readonly string[]): string | null {
  const a = new Set(current);
  const b = new Set(requested);
  if (b.size !== requested.length) return "A category is listed twice.";
  if (a.size !== b.size || [...a].some((id) => !b.has(id))) return "The list changed while you were sorting it. Reload and try again.";
  return null;
}
