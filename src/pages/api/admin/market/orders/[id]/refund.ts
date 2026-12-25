import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { db } from "@/lib/db";
import { auditBy, badInput, requireMarketAdmin } from "@/lib/market/admin-api";
import { getGateway } from "@/lib/market/gateway";
import { sendMoneyError } from "@/lib/market/money-api";
import { previewRefund, runRefund, startRefund, waiveCancelFee } from "@/lib/market/refund";
import { idParam } from "@/lib/market/seller-api";

export const config = { maxDuration: 60 };

const id = z.string().min(1).max(64);
const cents = z.number().int().min(0).max(100_000_000);
const amounts = { lines: z.array(z.object({ lineId: id, cents }).strict()).max(200), shipping: z.array(z.object({ subOrderId: id, cents }).strict()).max(50) };
const bodySchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("preview"), ...amounts, waive: z.boolean() }).strict(),
  z.object({
    action: z.literal("send"), ...amounts, reason: z.string().max(2000),
    // Null means the seller carries the card fee. Anything else is why we do.
    waiverReason: z.string().max(2000).nullable(),
    nonce: z.string().regex(/^[A-Za-z0-9-]{8,80}$/), expectedCents: cents,
  }).strict(),
  z.object({ action: z.literal("finish"), refundId: id }).strict(),
  z.object({ action: z.literal("waive"), refundId: id, reason: z.string().max(2000) }).strict(),
]);

// POST: show what a refund would do, send it, finish one that was cut off, or take over the card fee of a canceled booking. Super Admin only (R13). The refund is
// saved with its audit entry before Stripe is asked. Works with the marketplace off.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const actor = await requireMarketAdmin(req, res, { superAdminOnly: true });
  if (!actor) return;
  const orderId = idParam(req);
  if (!orderId) return res.status(404).json({ error: "That order doesn't exist." });
  const parsed = bodySchema.safeParse(req.body ?? {});
  if (!parsed.success) return badInput(res, parsed.error);
  const by = auditBy(req, actor);
  const { data } = parsed;
  try {
    if (data.action === "preview") return res.status(200).json({ preview: await previewRefund({ orderId, request: data, waive: data.waive }) });
    if (data.action === "send") return res.status(200).json({ refund: await startRefund({ ...data, orderId, request: { lines: data.lines, shipping: data.shipping }, by }) });
    if (data.action === "waive") return res.status(200).json({ waivedCents: await waiveCancelFee({ orderId, refundId: data.refundId, reason: data.reason, by }) });
    if (!(await db.marketRefund.findFirst({ where: { id: data.refundId, orderId }, select: { id: true } }))) return res.status(404).json({ error: "That refund doesn't exist." });
    return res.status(200).json({ refund: await runRefund(await getGateway(), data.refundId, { resumed: true, by }) });
  } catch (err) {
    return sendMoneyError(res, err);
  }
}
