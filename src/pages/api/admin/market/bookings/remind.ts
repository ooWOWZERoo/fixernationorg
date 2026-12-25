import type { NextApiRequest, NextApiResponse } from "next";
import { auditAs, requireMarketAdmin, sendRuleError } from "@/lib/market/admin-api";
import { remindAboutBookings } from "@/lib/market/booking-reminders";

export const config = { maxDuration: 60 };

// POST: send the booking reminders that are due now, the same as the hourly job. Any admin. Moves no money.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const actor = await requireMarketAdmin(req, res);
  if (!actor) return;
  try {
    const report = await remindAboutBookings();
    await auditAs(req, actor, "market.booking.reminders_run", "Booking", "due", { ...report });
    return res.status(200).json(report);
  } catch (err) {
    return sendRuleError(res, err);
  }
}
