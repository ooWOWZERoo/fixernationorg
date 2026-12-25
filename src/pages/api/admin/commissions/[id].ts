import type { NextApiRequest, NextApiResponse } from "next";
import { getServerSession } from "next-auth";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { logAction } from "@/lib/audit";
import { sendRuleError } from "@/lib/market/admin-api";
import { MARKET_COMMISSION_SOURCE, changeMarketCommission, isRefundReversal, payMarketCommission } from "@/lib/market/commission";

const ADMIN_ROLES = ["ADMIN", "SUPER_ADMIN"];

const TERMINAL_STATUSES = ["PAID", "REVERSED", "CANCELLED"];

const approveSchema = z.object({ action: z.literal("approve") });
const holdSchema = z.object({ action: z.literal("hold"), reason: z.string().max(500).optional() });
const releaseSchema = z.object({ action: z.literal("release") });
const paySchema = z.object({
  action: z.literal("pay"),
  payoutBatchId: z.string().max(100).optional(),
  notes: z.string().max(500).optional(),
  /** Required for a marketplace commission: how the affiliate was paid. */
  reference: z.string().max(200).optional(),
});
const reverseSchema = z.object({
  action: z.literal("reverse"),
  reason: z.string().min(1).max(500),
});

const patchSchema = z.discriminatedUnion("action", [
  approveSchema,
  holdSchema,
  releaseSchema,
  paySchema,
  reverseSchema,
]);

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "PATCH") {
    res.setHeader("Allow", "PATCH");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const session = await getServerSession(req, res, authOptions);
  if (!session || !ADMIN_ROLES.includes(session.user.adminRole)) {
    return res.status(403).json({ error: "Forbidden" });
  }

  const { id } = req.query as { id: string };

  const parsed = patchSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid request", issues: parsed.error.flatten() });
  }

  const entry = await db.commissionLedger.findUnique({
    where: { id },
    select: { id: true, status: true, affiliateId: true, sourceType: true, sourceRef: true },
  });
  if (!entry) return res.status(404).json({ error: "Not found" });

  // Its amount is in the marketplace ledger already, so changing the row alone would leave the two apart.
  if (isRefundReversal(entry)) {
    return res.status(409).json({ error: "This entry was added automatically when a marketplace order was refunded, so it can't be changed here.", code: "market_reversal_row" });
  }

  const isMarket = entry.sourceType === MARKET_COMMISSION_SOURCE;
  // Paying one of these is written to the marketplace ledger, and only a Super Admin moves money there.
  if (isMarket && parsed.data.action === "pay" && session.user.adminRole !== "SUPER_ADMIN") {
    return res.status(403).json({ error: "Only a Super Admin can mark a marketplace commission as paid.", code: "super_admin_only" });
  }
  // Sending the same marketplace payment twice is answered further down.
  const maybeReplay = isMarket && parsed.data.action === "pay" && entry.status === "PAID";

  if (TERMINAL_STATUSES.includes(entry.status) && !maybeReplay) {
    return res.status(409).json({ error: `Cannot modify a ${entry.status.toLowerCase()} entry.` });
  }

  const { action } = parsed.data;
  let updateData: Prisma.CommissionLedgerUpdateManyMutationInput = {};
  let auditAction = "";

  if (action === "approve") {
    if (!["PENDING", "ON_HOLD"].includes(entry.status)) {
      return res.status(409).json({ error: "Only PENDING or ON_HOLD entries can be approved." });
    }
    updateData = { status: "APPROVED", approvedAt: new Date(), approvedBy: session.user.id };
    auditAction = "commission.approved";
  }

  if (action === "hold") {
    if (!["PENDING", "APPROVED"].includes(entry.status)) {
      return res.status(409).json({ error: "Only PENDING or APPROVED entries can be put on hold." });
    }
    updateData = { status: "ON_HOLD" };
    if (parsed.data.reason) updateData.notes = parsed.data.reason;
    auditAction = "commission.held";
  }

  if (action === "release") {
    if (entry.status !== "ON_HOLD") {
      return res.status(409).json({ error: "Only ON_HOLD entries can be released." });
    }
    updateData = { status: "PENDING" };
    auditAction = "commission.released";
  }

  if (action === "pay" && !isMarket) {
    if (entry.status !== "APPROVED") {
      return res.status(409).json({ error: "Only APPROVED entries can be marked as paid." });
    }
    updateData = {
      status: "PAID",
      paidAt: new Date(),
      payoutBatchId: parsed.data.payoutBatchId ?? null,
    };
    if (parsed.data.notes) updateData.notes = parsed.data.notes;
    auditAction = "commission.paid";
  }

  if (action === "reverse") {
    updateData = {
      status: "REVERSED",
      reversedAt: new Date(),
      reversedBy: session.user.id,
      reversalReason: parsed.data.reason,
    };
    auditAction = "commission.reversed";
  }

  const select = {
    id: true,
    status: true,
    approvedAt: true,
    paidAt: true,
    reversedAt: true,
    reversalReason: true,
    payoutBatchId: true,
    notes: true,
  } as const;

  let updated;
  if (isMarket) {
    // A seller can't earn commission on their own sales, even if they joined the seller after the sale.
    // The check, the status change and the ledger entries commit together.
    const actor = { id: session.user.id, email: session.user.email };
    const payment = parsed.data.action === "pay" ? { ...parsed.data, reference: parsed.data.reference ?? "" } : null;
    try {
      const result = await db.$transaction(async (tx) => {
        const check = payment
          ? await payMarketCommission(tx, id, payment, actor)
          : await changeMarketCommission(tx, id, action as Exclude<typeof action, "pay">, updateData, actor);
        return { check, row: await tx.commissionLedger.findUniqueOrThrow({ where: { id }, select }) };
      }, { timeout: 20_000, maxWait: 10_000 });
      if (!result.check.ok) {
        const why = "This affiliate is now part of the seller's team or shares its payout account, so ";
        return res.status(409).json({ error: why + (payment ? "the commission can't be paid. Reverse it instead." : "the commission was reversed instead."), code: result.check.reason, status: result.row.status });
      }
      // Everything about a payment is in its own audit entry, written with it.
      if (payment) return res.status(200).json(result.row);
      updated = result.row;
    } catch (err) {
      return sendRuleError(res, err);
    }
  } else {
    // Only if it's still where it was. "Pay all" or another admin may have moved it since, and a paid entry has to stay paid.
    const [moved, row] = await db.$transaction([
      db.commissionLedger.updateMany({ where: { id, status: entry.status }, data: updateData }),
      db.commissionLedger.findUnique({ where: { id }, select }),
    ]);
    if (moved.count !== 1 || !row) {
      return res.status(409).json({ error: "This commission changed while you were looking at it, so nothing was saved. Reload the page to see where it is.", code: "commission_changed" });
    }
    updated = row;
  }

  logAction({
    actorId: session.user.id,
    actorEmail: session.user.email,
    action: auditAction,
    resource: "CommissionLedger",
    resourceId: id,
    metadata: { affiliateId: entry.affiliateId, fromStatus: entry.status, toStatus: updated.status },
  }).catch(console.error);

  return res.status(200).json(updated);
}
