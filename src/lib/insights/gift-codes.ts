// Summary numbers and plain-language insights for the admin Gift codes page. Pure.
import type { InsightData } from "@/components/dashboard/parts";
import { DAY_MS, pctOf, plural } from "@/lib/admin-stats";

export const EXPIRY_WINDOW_DAYS = 14;

export interface GiftCodeLike {
  expiresAt: string | null;
  redeemedAt: string | null;
}

export interface GiftCodeSummary {
  total: number;
  unredeemed: number;
  redeemed: number;
  rate: string;
  // Unredeemed codes whose expiry date falls in the next 14 days.
  expiringSoon: number;
}

export function summarizeGiftCodes(codes: GiftCodeLike[], now: number): GiftCodeSummary {
  const redeemed = codes.filter((c) => c.redeemedAt).length;
  const expiringSoon = codes.filter((c) => {
    if (c.redeemedAt || !c.expiresAt) return false;
    const t = new Date(c.expiresAt).getTime();
    return t >= now && t <= now + EXPIRY_WINDOW_DAYS * DAY_MS;
  }).length;
  return {
    total: codes.length,
    unredeemed: codes.length - redeemed,
    redeemed,
    rate: pctOf(redeemed, codes.length),
    expiringSoon,
  };
}

export function giftCodeInsights(s: GiftCodeSummary): InsightData[] {
  const out: InsightData[] = [];
  if (s.expiringSoon > 0) {
    out.push({
      id: "gift-codes-expiring",
      tone: "watch",
      text: `${plural(s.expiringSoon, "unredeemed code expires", "unredeemed codes expire")} within ${EXPIRY_WINDOW_DAYS} days. Send them out or let the recipients know.`,
      href: "/admin/gift-codes#available-codes",
      linkLabel: "See available codes",
    });
  }
  return out;
}
