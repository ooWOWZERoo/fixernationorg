// Shared start and error handling for the /api/market/seller/* handlers.
import type { NextApiRequest, NextApiResponse } from "next";
import { Prisma, type SellerMemberRole } from "@prisma/client";
import { getClientIp } from "@/lib/audit";
import { checkRateLimit } from "@/lib/rate-limit";
import { sendRuleError } from "./admin-api";
import { requireMarketApi } from "./gate";
import { requireSellerMember, type SellerContext } from "./seller-access";
import type { Who } from "./seller-listings";

/**
 * Market switch, sign-in, team membership, role and (for changes) a rate limit.
 * Reads are open to the whole team; changes need OWNER or MANAGER. Sends the
 * refusal itself and returns null. `existingRecords` is for orders and the like,
 * which stay open to their seller after the marketplace is turned off. It skips
 * that one check and nothing else.
 */
export async function sellerRequest(req: NextApiRequest, res: NextApiResponse, opts: { existingRecords?: boolean } = {}): Promise<Who | null> {
  res.setHeader("Cache-Control", "private, no-store");
  if (!opts.existingRecords && !(await requireMarketApi(req, res))) return null;
  const writes = req.method !== "GET" && req.method !== "HEAD";
  const minRole: SellerMemberRole = writes ? "MANAGER" : "STAFF";
  const ctx: SellerContext | null = await requireSellerMember(req, res, minRole);
  if (!ctx) return null;
  if (writes) {
    const rl = await checkRateLimit("mkt-seller-write:" + ctx.userId, 120, 10 * 60 * 1000);
    if (!rl.allowed) {
      res.status(429).json({ error: "That's a lot of changes at once. Wait a few minutes and try again." });
      return null;
    }
  }
  return { ctx, ip: getClientIp(req) };
}

/** Refused rules and database clashes become plain responses. Anything else is rethrown. */
export function sendSellerError(res: NextApiResponse, err: unknown): void {
  if (err instanceof Prisma.PrismaClientKnownRequestError && (err.code === "P2002" || err.code === "P2003")) {
    res.status(409).json({ error: "That clashed with another change. Reload and try again.", code: "conflict" });
    return;
  }
  sendRuleError(res, err);
}

export const idParam = (req: NextApiRequest, name = "id"): string | null => {
  const v = req.query[name];
  return typeof v === "string" && v.length > 0 && v.length <= 64 ? v : null;
};
