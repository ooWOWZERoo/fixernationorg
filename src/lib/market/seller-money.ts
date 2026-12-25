// What a seller sees about their own money: what was sent, what's still to come, and what
// we're keeping back, why and until when. Admin notes and dispute ids never get in here.
import { Prisma, type PayoutHoldReason } from "@prisma/client";
import { db } from "@/lib/db";
import { arePayoutsPaused } from "./payout-pause";
import { reserveLeft } from "./reserve-core";
import { owedOn } from "./transfers";

/** Why money that's still owed hasn't gone out. The first one that fits, except that every hold is named. */
export type SellerWait = "not_delivered" | "on_hold" | "waiting" | "seller_suspended" | "stripe_not_ready" | "paused" | "next_payout";

export interface SellerPartMoney {
  sentCents: number;
  /** Still to be paid. Below zero, the seller owes it. */
  owedCents: number;
  /** Stripe's card fee isn't known yet, so it will be a little less. */
  feePending: boolean;
  wait: SellerWait;
  /** Each kind once. */
  holds: PayoutHoldReason[];
  payoutEligibleAt: string | null;
  reserve: { cents: number; releaseAt: string } | null;
}

/** For one part of an order. The caller has checked that it's this seller's. */
export async function loadSellerPartMoney(subOrderId: string, now: Date = new Date()): Promise<SellerPartMoney> {
  const [s, owedCents, paused] = await Promise.all([
    db.marketSubOrder.findUniqueOrThrow({
      where: { id: subOrderId },
      select: {
        status: true, payoutEligibleAt: true, reserve: true,
        seller: { select: { status: true, stripeTransfersActive: true } },
        holds: { where: { releasedAt: null }, orderBy: { placedAt: "asc" }, select: { reason: true } },
        transfers: { where: { status: "SENT" }, select: { amountCents: true, reversedCents: true } },
        order: { select: { payments: { where: { status: "PAID", processingFeeCents: null }, select: { id: true } } } },
      },
    }),
    owedOn(db, subOrderId),
    arePayoutsPaused(),
  ]);
  const holds = [...new Set(s.holds.map((h) => h.reason))];
  const delivered = s.status === "DELIVERED" || s.status === "COMPLETED";
  const wait: SellerWait =
    holds.length > 0 ? "on_hold"
    : !delivered ? "not_delivered"
    : s.payoutEligibleAt === null || s.payoutEligibleAt > now ? "waiting"
    : s.seller.status !== "ACTIVE" ? "seller_suspended"
    : !s.seller.stripeTransfersActive ? "stripe_not_ready"
    : paused ? "paused" : "next_payout";
  const left = s.reserve ? reserveLeft(s.reserve) : 0;
  return {
    sentCents: s.transfers.reduce((n, t) => n + t.amountCents - t.reversedCents, 0),
    owedCents, feePending: s.order.payments.length > 0, wait, holds,
    payoutEligibleAt: s.payoutEligibleAt?.toISOString() ?? null,
    reserve: s.reserve && left > 0 ? { cents: left, releaseAt: s.reserve.releaseAt.toISOString() } : null,
  };
}

export interface HeldRow {
  subOrderId: string;
  title: string;
  onHoldCents: number;
  holds: PayoutHoldReason[];
  reserveCents: number;
  releaseAt: string | null;
}

export interface SellerHeldMoney {
  onHoldCents: number;
  reserveCents: number;
  /** Orders with money kept back, soonest release first. */
  rows: HeldRow[];
  more: boolean;
}

const MAX_ROWS = 10;

/** Everything of this seller's that's on hold or in a reserve. */
export async function loadSellerHeldMoney(sellerId: string): Promise<SellerHeldMoney> {
  type Row = { id: string; owed: number; reserve: number; releaseAt: Date | null; holds: PayoutHoldReason[]; title: string | null };
  const rows = await db.$queryRaw<Row[]>(Prisma.sql`
    SELECT d.* FROM (
      SELECT s."id",
        COALESCE((SELECT -SUM(e."amountCents") FROM "MarketLedgerEntry" e WHERE e."subOrderId" = s."id" AND e."account" = 'SELLER_PAYABLE'), 0)::int AS "owed",
        COALESCE(r."heldCents" - r."consumedCents" - r."releasedCents", 0)::int AS "reserve", r."releaseAt",
        ARRAY(SELECT DISTINCT h."reason"::text FROM "MarketPayoutHold" h WHERE h."subOrderId" = s."id" AND h."releasedAt" IS NULL ORDER BY 1) AS "holds",
        (SELECT l."titleSnapshot" FROM "MarketOrderLine" l WHERE l."subOrderId" = s."id" ORDER BY l."id" LIMIT 1) AS "title"
      FROM "MarketSubOrder" s LEFT JOIN "MarketSellerReserve" r ON r."subOrderId" = s."id" AND r."status" = 'HELD'
      WHERE s."sellerId" = ${sellerId}
    ) d WHERE d."reserve" > 0 OR (d."owed" > 0 AND cardinality(d."holds") > 0)
    ORDER BY d."releaseAt" NULLS FIRST, d."id"`);
  const all = rows.map((r) => ({
    subOrderId: r.id, title: r.title ?? "Order", onHoldCents: r.holds.length > 0 ? Math.max(0, r.owed) : 0, holds: r.holds, reserveCents: r.reserve,
    releaseAt: r.reserve > 0 ? r.releaseAt?.toISOString() ?? null : null,
  }));
  return { onHoldCents: all.reduce((n, r) => n + r.onHoldCents, 0), reserveCents: all.reduce((n, r) => n + r.reserveCents, 0), rows: all.slice(0, MAX_ROWS), more: all.length > MAX_ROWS };
}
