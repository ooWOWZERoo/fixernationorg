import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { badInput } from "@/lib/market/admin-api";
import { saveSellerEvidence } from "@/lib/market/chargeback-actions";
import { idParam, sellerRequest, sendSellerError } from "@/lib/market/seller-api";

const bodySchema = z.object({ text: z.string().max(25_000) }).strict();

// POST: what the seller knows about a disputed payment, for our team. Owners and managers only, a suspended seller too.
// Somebody else's dispute is a 404. It's about an existing order, so the marketplace switch isn't looked at.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const who = await sellerRequest(req, res, { existingRecords: true, statuses: ["ACTIVE", "SUSPENDED"] });
  if (!who) return;
  const id = idParam(req);
  if (!id) return res.status(404).json({ error: "That dispute doesn't exist." });
  const parsed = bodySchema.safeParse(req.body ?? {});
  if (!parsed.success) return badInput(res, parsed.error);
  try {
    await saveSellerEvidence({ id, sellerId: who.ctx.seller.id, text: parsed.data.text, by: { actor: { id: who.ctx.userId, email: who.ctx.email ?? "" }, ip: who.ip } });
    return res.status(200).json({ done: true });
  } catch (err) {
    return sendSellerError(res, err);
  }
}
