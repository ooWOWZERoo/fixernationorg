import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { badInput, sendRuleError } from "@/lib/market/admin-api";
import { allowBooking, bookingUser } from "@/lib/market/booking-api";
import { MESSAGE_MAX, loadThread, sendMessage, threadAccess } from "@/lib/market/booking-messages";
import { idParam } from "@/lib/market/seller-api";

const bodySchema = z.object({ body: z.string().min(1, "Write something first.").max(MESSAGE_MAX, "That's too long.") }).strict();

// GET the messages on a booking, or POST one. For its buyer and the seller's team. Anyone else gets a 404.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const who = await bookingUser(req, res, ["GET", "POST"]);
  if (!who) return;
  const id = idParam(req);
  const access = id && (await threadAccess(id, who.id));
  if (!access) return res.status(404).json({ error: "Not found" });
  if (req.method === "POST") {
    if (!(await allowBooking(res, "mkt-message:" + who.id, 20))) return;
    const parsed = bodySchema.safeParse(req.body ?? {});
    if (!parsed.success) return badInput(res, parsed.error);
    try {
      await sendMessage(access, who.id, parsed.data.body);
    } catch (err) {
      return sendRuleError(res, err);
    }
  }
  return res.status(req.method === "POST" ? 201 : 200).json({ messages: await loadThread(access), canSend: access.canSend });
}
