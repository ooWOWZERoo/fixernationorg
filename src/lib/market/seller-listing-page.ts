// Server-side start for the seller listing and shipping pages. Builds on
// loadSellerPage: marketplace switch, sign-in and team membership, then the
// seller must be active (a seller who isn't goes back to the home page, which says why).
import type { GetServerSidePropsContext } from "next";
import type { Seller, SellerMemberRole } from "@prisma/client";
import { db } from "@/lib/db";
import { readRule } from "./rules";
import { CHOOSE_FIRST, loadSellerPage, type SellerPageResult } from "./seller-page";

export type ListingsPageResult =
  | { stop: Extract<SellerPageResult, { stop: unknown }>["stop"] }
  | { seller: Seller; role: SellerMemberRole; canEdit: boolean };

export async function loadListingsPage(ctx: GetServerSidePropsContext): Promise<ListingsPageResult> {
  const r = await loadSellerPage(ctx);
  if ("stop" in r) return r;
  if ("choose" in r) return { stop: CHOOSE_FIRST };
  if (r.seller.status !== "ACTIVE") {
    return { stop: { redirect: { destination: "/account/seller?sellerId=" + encodeURIComponent(r.seller.id), permanent: false } } };
  }
  return { seller: r.seller, role: r.role, canEdit: r.role === "OWNER" || r.role === "MANAGER" };
}

export async function activeCategories(): Promise<{ id: string; name: string }[]> {
  return db.marketCategory.findMany({ where: { active: true, OR: [{ parentId: null }, { parent: { active: true } }] }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }], select: { id: true, name: true } });
}

/** What a service with no cutoff of its own gets. Null while the rule isn't set. */
export const defaultCancelHours = (): Promise<number | null> => readRule("cancelFreeHours");

export function shippingOptions(sellerId: string): Promise<{ id: string; name: string }[]> {
  return db.shippingProfile.findMany({ where: { sellerId }, orderBy: [{ name: "asc" }, { id: "asc" }], select: { id: true, name: true } });
}
