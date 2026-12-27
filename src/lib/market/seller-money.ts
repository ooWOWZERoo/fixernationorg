// What a seller sees about their own money: what was sent, what's still to come, and what
// we're keeping back, why and until when. Admin notes and dispute ids never get in here.
import { Prisma, type PayoutHoldReason } from "@prisma/client";
import { db } from "@/lib/db";
import { sellerCanBePaid } from "./payout-core";
import { arePayoutsPaused } from "./payout-pause";
import { getPolicyNumber } from "./policy";
import { reserveFor, reserveLeft } from "./reserve-core";
import { owedOn } from "./transfers";

/** Why money that's still owed hasn't gone out. The first one that fits, except that every hold is named. */
export type SellerWait = "not_delivered" | "on_hold" | "waiting" | "seller_suspended" | "closed_suspended" | "stripe_not_ready" | "paused" | "next_payout";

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
  /** What the first payout would keep back if it ran now. Null when it would keep nothing. */
  reserveEstimate: { cents: number; releaseDays: number } | null;
}

/** For one part of an order. The caller has checked that it's this seller's. */
export async function loadSellerPartMoney(subOrderId: string, now: Date = new Date()): Promise<SellerPartMoney> {
  const [s, owedCents, paused, bps, releaseDays] = await Promise.all([
    db.marketSubOrder.findUniqueOrThrow({
      where: { id: subOrderId },
      select: {
        status: true, payoutEligibleAt: true, reserve: true, lines: true,
        seller: { select: { status: true, suspendedAt: true, tier: true, stripeTransfersActive: true } },
        holds: { where: { releasedAt: null }, orderBy: { placedAt: "asc" }, select: { reason: true } },
        transfers: { where: { status: { not: "FAILED" } }, select: { status: true, amountCents: true, reversedCents: true } },
        order: { select: { payments: { where: { status: "PAID", processingFeeCents: null }, select: { id: true } } } },
      },
    }),
    owedOn(db, subOrderId),
    arePayoutsPaused(),
    getPolicyNumber("reserves.newSellerBps"),
    getPolicyNumber("reserves.releaseDays"),
  ]);
  const holds = [...new Set(s.holds.map((h) => h.reason))];
  const delivered = s.status === "DELIVERED" || s.status === "COMPLETED";
  const wait: SellerWait =
    holds.length > 0 ? "on_hold"
    : !delivered ? "not_delivered"
    : s.payoutEligibleAt === null || s.payoutEligibleAt > now ? "waiting"
    : !sellerCanBePaid(s.seller) ? (s.seller.status === "CLOSED" ? "closed_suspended" : "seller_suspended")
    : !s.seller.stripeTransfersActive ? "stripe_not_ready"
    : paused ? "paused" : "next_payout";
  const left = s.reserve ? reserveLeft(s.reserve) : 0;
  // The same conditions as holdReserve(), except that it doesn't have to be delivered yet.
  const beforeFirstPayout = s.status !== "COMPLETED" && s.transfers.length === 0 && s.reserve === null && s.seller.tier === "NEW";
  const estimate = beforeFirstPayout && owedCents > 0 ? Math.min(reserveFor(s.lines, { bps, releaseDays }), owedCents) : 0;
  return {
    sentCents: s.transfers.filter((t) => t.status === "SENT").reduce((n, t) => n + t.amountCents - t.reversedCents, 0),
    owedCents, feePending: s.order.payments.length > 0, wait, holds,
    payoutEligibleAt: s.payoutEligibleAt?.toISOString() ?? null,
    reserve: s.reserve && left > 0 ? { cents: left, releaseAt: s.reserve.releaseAt.toISOString() } : null,
    reserveEstimate: estimate > 0 && releaseDays !== null ? { cents: estimate, releaseDays } : null,
  };
}

export interface HeldRow {
  subOrderId: string;
  title: string;
  simulated: boolean;
  onHoldCents: number;
  holds: PayoutHoldReason[];
  reserveCents: number;
  releaseAt: string | null;
}

export interface HeldTotal {
  simulated: boolean;
  onHoldCents: number;
  reserveCents: number;
}

export interface SellerHeldMoney {
  /** Real money first. Test money is never added to it. */
  totals: HeldTotal[];
  /** Orders with money kept back, soonest release first. */
  rows: HeldRow[];
  more: boolean;
}

const MAX_ROWS = 10;

/** Everything of this seller's that's on hold or in a reserve. */
export async function loadSellerHeldMoney(sellerId: string): Promise<SellerHeldMoney> {
  type Row = { id: string; simulated: boolean; owed: number; reserve: number; releaseAt: Date | null; holds: PayoutHoldReason[]; title: string | null };
  const rows = await db.$queryRaw<Row[]>(Prisma.sql`
    SELECT d.* FROM (
      SELECT s."id", o."simulated",
        COALESCE((SELECT -SUM(e."amountCents") FROM "MarketLedgerEntry" e WHERE e."subOrderId" = s."id" AND e."account" = 'SELLER_PAYABLE'), 0)::int AS "owed",
        COALESCE(r."heldCents" - r."consumedCents" - r."releasedCents", 0)::int AS "reserve", r."releaseAt",
        ARRAY(SELECT DISTINCT h."reason"::text FROM "MarketPayoutHold" h WHERE h."subOrderId" = s."id" AND h."releasedAt" IS NULL ORDER BY 1) AS "holds",
        (SELECT l."titleSnapshot" FROM "MarketOrderLine" l WHERE l."subOrderId" = s."id" ORDER BY l."id" LIMIT 1) AS "title"
      FROM "MarketSubOrder" s JOIN "MarketOrder" o ON o."id" = s."orderId" LEFT JOIN "MarketSellerReserve" r ON r."subOrderId" = s."id" AND r."status" = 'HELD'
      WHERE s."sellerId" = ${sellerId}
    ) d WHERE d."reserve" > 0 OR (d."owed" > 0 AND cardinality(d."holds") > 0)
    ORDER BY d."releaseAt" NULLS FIRST, d."id"`);
  const all = rows.map((r) => ({
    subOrderId: r.id, title: r.title ?? "Order", simulated: r.simulated, onHoldCents: r.holds.length > 0 ? Math.max(0, r.owed) : 0, holds: r.holds, reserveCents: r.reserve,
    releaseAt: r.reserve > 0 ? r.releaseAt?.toISOString() ?? null : null,
  }));
  const totals = [false, true].flatMap((simulated) => {
    const mine = all.filter((r) => r.simulated === simulated);
    return mine.length > 0 ? [{ simulated, onHoldCents: mine.reduce((n, r) => n + r.onHoldCents, 0), reserveCents: mine.reduce((n, r) => n + r.reserveCents, 0) }] : [];
  });
  return { totals, rows: all.slice(0, MAX_ROWS), more: all.length > MAX_ROWS };
}
