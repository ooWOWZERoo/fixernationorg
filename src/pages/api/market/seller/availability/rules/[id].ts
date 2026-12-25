import type { NextApiRequest, NextApiResponse } from "next";
import { badInput } from "@/lib/market/admin-api";
import { deleteRule, updateRule } from "@/lib/market/availability";
import { ruleSchema } from "@/lib/market/availability-core";
import { idParam, sellerRequest, sendSellerError } from "@/lib/market/seller-api";

// PATCH: save weekly hours, all fields at once. DELETE: remove them. Existing bookings don't change.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "PATCH" && req.method !== "DELETE") {
    res.setHeader("Allow", "PATCH, DELETE");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const who = await sellerRequest(req, res);
  if (!who) return;
  const id = idParam(req);
  if (!id) return res.status(404).json({ error: "Not found" });
  try {
    if (req.method === "DELETE") {
      await deleteRule(who, id);
      return res.status(200).json({ deleted: true });
    }
    const parsed = ruleSchema.safeParse(req.body);
    if (!parsed.success) return badInput(res, parsed.error);
    return res.status(200).json({ rule: await updateRule(who, id, parsed.data) });
  } catch (err) {
    return sendSellerError(res, err);
  }
}
