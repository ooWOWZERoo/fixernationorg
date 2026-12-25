import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { auditAs, auditBy, badInput, requireMarketAdmin } from "@/lib/market/admin-api";
import { trySweepBookings } from "@/lib/market/booking-lifecycle";
import { sendMoneyError } from "@/lib/market/money-api";
import { getGateway } from "@/lib/market/gateway";
import { payPart, runPayoutSweep } from "@/lib/market/payout";
import { releaseOverdueHolds } from "@/lib/market/reservations";

export const config = { maxDuration: 60 };

const bodySchema = z.object({ subOrderId: z.string().min(1).max(64).optional() }).strict();

// POST: free overdue holds, close bookings whose balance is overdue, and pay sellers now, whatever day it is, or retry one part of an order. Super Admin only. The run is audited
// here, and each transfer is audited together with its ledger entry. Works with the marketplace off.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const actor = await requireMarketAdmin(req, res, { superAdminOnly: true });
  if (!actor) return;
  const parsed = bodySchema.safeParse(req.body ?? {});
  if (!parsed.success) return badInput(res, parsed.error);
  const by = auditBy(req, actor);
  const { subOrderId } = parsed.data;
  try {
    // Before any money moves, so there's always a record of who pressed the button.
    await auditAs(req, actor, subOrderId ? "market.payout.retry_requested" : "market.payout.run_requested", "MarketSubOrder", subOrderId ?? "all", {});
    if (subOrderId) return res.status(200).json({ part: await payPart(await getGateway(), { subOrderId, now: new Date(), by }) });
    await releaseOverdueHolds(getGateway, by);
    await trySweepBookings({ by });
    return res.status(200).json({ sweep: await runPayoutSweep({ force: true, by }) });
  } catch (err) {
    return sendMoneyError(res, err);
  }
}
