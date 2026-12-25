import type { NextApiRequest, NextApiResponse } from "next";
import { badInput } from "@/lib/market/admin-api";
import { createRule } from "@/lib/market/availability";
import { ruleSchema } from "@/lib/market/availability-core";
import { sellerRequest, sendSellerError } from "@/lib/market/seller-api";

// POST: add weekly hours.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const who = await sellerRequest(req, res);
  if (!who) return;
  const parsed = ruleSchema.safeParse(req.body);
  if (!parsed.success) return badInput(res, parsed.error);
  try {
    return res.status(201).json({ rule: await createRule(who, parsed.data) });
  } catch (err) {
    return sendSellerError(res, err);
  }
}
