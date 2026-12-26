import type { NextApiRequest, NextApiResponse } from "next";
import { applicationHints, listSellerCredentials, loadCredentialPolicy, submitCredential } from "@/lib/market/credentials";
import { sellerRequest, sendSellerError } from "@/lib/market/seller-api";

// GET: this seller's credentials, and whether sending one is open. POST: send a license or insurance record to be
// checked. Only the shop's owner can send one, and only the owner gets the hints from their own application. We keep the last four characters of a number, never the whole thing.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const who = await sellerRequest(req, res, { minRole: req.method === "POST" ? "OWNER" : "STAFF" });
  if (!who) return;
  const { seller } = who.ctx;
  try {
    if (req.method === "GET") {
      const [credentials, policy, hints] = await Promise.all([listSellerCredentials(seller.id, seller.timezone), loadCredentialPolicy(), who.ctx.role === "OWNER" ? applicationHints(seller.ownerUserId) : { licenseLast4: null, insuranceCarrier: null, insuranceExpiry: null }]);
      return res.status(200).json({ credentials, open: policy.open, kinds: policy.open ? policy.kinds : [], expiryRule: policy.open ? policy.expiryRule : null, hints });
    }
    return res.status(201).json({ credential: await submitCredential(who, req.body) });
  } catch (err) {
    return sendSellerError(res, err);
  }
}
