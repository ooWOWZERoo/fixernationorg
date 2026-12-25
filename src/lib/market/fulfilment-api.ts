// Shared start for the seller order routes (/api/market/seller/orders/[id]/*).
import type { NextApiRequest, NextApiResponse } from "next";
import type { SellerMemberRole } from "@prisma/client";
import { z } from "zod";
import { getClientIp } from "@/lib/audit";
import type { AuditBy } from "./audit-row";
import { requireSubOrderSeller, type SubOrderSeller } from "./participant";
import { allowSellerWrite, idParam } from "./seller-api";

export const shipmentBody = z.object({
  carrier: z.string().max(40),
  otherCarrier: z.string().max(80).nullish(),
  trackingNumber: z.string().max(80),
}).strict();

export interface SellerOrderCall {
  seller: SubOrderSeller;
  by: AuditBy;
}

/**
 * POST only. Anyone on the seller's team may do these unless `minRole` says otherwise, a suspended seller too (orders they
 * were already paid for still go out), and the marketplace switch isn't looked at. An order
 * that belongs to another seller, or isn't paid, is a 404. Sends the refusal and returns null.
 */
export async function sellerOrderRequest(req: NextApiRequest, res: NextApiResponse, minRole: SellerMemberRole = "STAFF"): Promise<SellerOrderCall | null> {
  res.setHeader("Cache-Control", "private, no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    res.status(405).json({ error: "Method not allowed" });
    return null;
  }
  const seller = await requireSubOrderSeller(req, res, idParam(req), { minRole, statuses: ["ACTIVE", "SUSPENDED"] });
  if (!seller) return null;
  if (!(await allowSellerWrite(res, seller.userId))) return null;
  return { seller, by: { actor: { id: seller.userId, email: seller.email }, ip: getClientIp(req) } };
}
