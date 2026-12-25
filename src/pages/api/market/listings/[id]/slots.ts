import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { loadSlots } from "@/lib/market/bookings";
import { requireBookingApi } from "@/lib/market/gate";
import { idParam } from "@/lib/market/seller-api";
import { MAX_DAYS_AHEAD, MAX_SLOT_DAYS, addDays, localDay, parseDay } from "@/lib/market/slots-core";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

const day = z.string().refine((v) => parseDay(v) !== null).optional();
const querySchema = z.object({ from: day, to: day }).refine((v) => v.to === undefined || (v.from !== undefined && v.from <= v.to && v.to < addDays(v.from, MAX_SLOT_DAYS)));

// GET: open times for a service. Public. from and to are dates on the seller's calendar, both included.
// Answers with start and end instants and the seller's time zone, and nothing about who booked the rest.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (!(await requireBookingApi(req, res))) return;
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");

  const rl = await checkRateLimit("market-slots:" + getClientIp(req), 60, 60_000);
  if (!rl.allowed) {
    res.setHeader("Retry-After", "60");
    return res.status(429).json({ error: "Too many requests. Wait a minute and try again." });
  }

  const parsed = querySchema.safeParse({ from: req.query.from, to: req.query.to });
  if (!parsed.success) return res.status(400).json({ error: "Pick a start and end date no more than " + MAX_SLOT_DAYS + " days apart." });
  // A day of slack for time zones ahead of UTC. Also keeps the dates worked out from it inside the calendar.
  if (parsed.data.from && parsed.data.from > addDays(localDay("UTC", new Date()), MAX_DAYS_AHEAD + 1)) {
    return res.status(400).json({ error: "Pick a start date within the next year." });
  }
  const id = idParam(req);
  const list = id ? await loadSlots(id, parsed.data) : null;
  if (!list) return res.status(404).json({ error: "Not found" });
  return res.status(200).json(list);
}
