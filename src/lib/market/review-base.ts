// Shared by the review code: the policy values it needs, and what one order line has to say about whether it can be reviewed.
// Reviews follow the marketplace switch and three policy values. While any of them is unset, nothing about reviews shows
// and nobody is asked. The values are never replaced by the recommended ones.
import type { Prisma } from "@prisma/client";
import { isMarketEnabled } from "./flags";
import { getPolicy } from "./policy";
import type { LineFacts } from "./review-core";

export interface ReviewPolicy {
  windowDays: number;
  premoderate: boolean;
  editWindowDays: number;
  /** Replies have their own switch. Unset or off means sellers can't reply. */
  sellerReply: boolean;
}

/** Null while any of the three values reviews need is unset. */
export async function loadReviewPolicy(): Promise<ReviewPolicy | null> {
  const [window, premoderate, edit, reply] = await Promise.all([getPolicy("reviews.windowDays"), getPolicy("reviews.premoderate"), getPolicy("reviews.editWindowDays"), getPolicy("reviews.sellerReply")]);
  if (!window.configured || typeof window.value !== "number") return null;
  if (!premoderate.configured || typeof premoderate.value !== "boolean") return null;
  if (!edit.configured || typeof edit.value !== "number") return null;
  return { windowDays: window.value, premoderate: premoderate.value, editWindowDays: edit.value, sellerReply: reply.configured && reply.value === true };
}

/** The policy, or null when the marketplace is off or a value is unset. */
export async function reviewsOn(): Promise<ReviewPolicy | null> {
  if (!(await isMarketEnabled())) return null;
  return loadReviewPolicy();
}

export const LINE_SELECT = {
  id: true,
  type: true,
  listingId: true,
  titleSnapshot: true,
  subOrder: {
    select: {
      id: true, orderId: true, sellerId: true, status: true, deliveredAt: true,
      seller: { select: { displayName: true } },
      order: { select: { buyerId: true, paidAt: true, simulated: true } },
    },
  },
  booking: { select: { status: true, completedAt: true, endAt: true } },
  review: { select: { id: true } },
  reviewRequest: { select: { windowDays: true, skipped: true } },
} satisfies Prisma.MarketOrderLineSelect;

export type LineRow = Prisma.MarketOrderLineGetPayload<{ select: typeof LINE_SELECT }>;

export const factsOf = (l: LineRow): LineFacts => ({
  listingType: l.type,
  orderPaidAt: l.subOrder.order.paidAt,
  partStatus: l.subOrder.status,
  deliveredAt: l.subOrder.deliveredAt,
  bookingStatus: l.booking?.status ?? null,
  bookingCompletedAt: l.booking?.completedAt ?? null,
  bookingEndAt: l.booking?.endAt ?? null,
});
