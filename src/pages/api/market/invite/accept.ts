import type { NextApiRequest, NextApiResponse } from "next";
import { getServerSession } from "next-auth";
import { getClientIp } from "@/lib/audit";
import { authOptions } from "@/lib/auth";
import { checkRateLimit } from "@/lib/rate-limit";
import { badInput, sendRuleError } from "@/lib/market/admin-api";
import { isMarketEnabled } from "@/lib/market/flags";
import { acceptInvite } from "@/lib/market/invites";
import { acceptInviteSchema } from "@/lib/market/seller-input";

// POST: accept a seller invitation. Public, and open while the marketplace is
// off (see invites.ts). The token comes in the body so it stays out of this URL.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const ip = getClientIp(req);
  const rl = await checkRateLimit("mkt-invite-accept:" + (ip ?? "unknown"), 20, 15 * 60 * 1000);
  if (!rl.allowed) return res.status(429).json({ error: "That's a lot of tries. Wait a few minutes and try again." });
  const parsed = acceptInviteSchema.safeParse(req.body);
  if (!parsed.success) return badInput(res, parsed.error);

  const session = await getServerSession(req, res, authOptions);
  const visitor = session?.user?.id ? { id: session.user.id, email: session.user.email ?? null } : null;
  try {
    const { resetToken } = await acceptInvite(parsed.data.token, parsed.data.name, visitor, ip);
    // The seller page is a 404 while the marketplace is off, so send them somewhere that works.
    const home = (await isMarketEnabled()) ? "/account/seller" : "/dashboard";
    const next = resetToken ? "/reset-password?" + new URLSearchParams({ token: resetToken, callbackUrl: home }).toString() : home;
    return res.status(200).json({ next });
  } catch (err) {
    return sendRuleError(res, err);
  }
}
