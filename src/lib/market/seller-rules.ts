// Seller rules. Pure: no imports.

export type SellerStatusName = "DRAFT" | "ACTIVE" | "SUSPENDED" | "CLOSED";
export type SellerRoleName = "OWNER" | "MANAGER" | "STAFF";

export const RESERVED_SLUGS = ["admin", "cart", "api"];
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Returns a message when the slug can't be used, otherwise null. */
export function slugProblem(slug: string): string | null {
  if (slug.length < 3 || slug.length > 60) return "Use between 3 and 60 characters.";
  if (!SLUG.test(slug)) return "Use lowercase letters, numbers and single hyphens.";
  if (RESERVED_SLUGS.includes(slug)) return "That web address is reserved.";
  return null;
}

export function isTimeZone(value: string): boolean {
  if (!/^[A-Za-z]/.test(value)) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

const NEXT: Record<SellerStatusName, SellerStatusName[]> = {
  DRAFT: ["ACTIVE", "CLOSED"],
  ACTIVE: ["SUSPENDED", "CLOSED"],
  SUSPENDED: ["ACTIVE", "CLOSED"],
  CLOSED: [],
};

export function canChangeStatus(from: SellerStatusName, to: SellerStatusName): boolean {
  return NEXT[from].includes(to);
}

const RANK: Record<SellerRoleName, number> = { STAFF: 1, MANAGER: 2, OWNER: 3 };

export function hasSellerRole(role: SellerRoleName, minRole: SellerRoleName): boolean {
  return RANK[role] >= RANK[minRole];
}

/** Money reports count real sellers only. Test sellers are there to try the flow. */
export function isRealSeller(seller: { isTest: boolean }): boolean {
  return !seller.isTest;
}
