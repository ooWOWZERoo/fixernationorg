// A settled case comes back when its refund didn't reach the buyer after all.
import type { Prisma } from "@prisma/client";
import { marketAuditTx } from "./audit-row";
import { FINISHED } from "./case-core";
import { notifyCase } from "./case-notify";
import { adminCasePath } from "./case-text";
import { placePayoutHold } from "./holds";
import { notifyAdmins } from "./order-notify";
import { formatCents } from "./terms-form";

/**
 * Puts the case that was settled with this refund back with our team, with its payout hold, and
 * tells everybody. When the buyer has since opened another case for the same item, that one is
 * enough, and admins only get a link to this one. False when no case was settled with it.
 * Call lockOrder() first, after the refund was marked as failed.
 */
export async function reopenAfterBounce(tx: Prisma.TransactionClient, refund: { id: string; amountCents: number; stripeRefundId: string | null }, now: Date): Promise<boolean> {
  const c = await tx.marketCase.findUnique({ where: { marketRefundId: refund.id } });
  if (!c || c.status !== "RESOLVED") return false;
  const tellAdmins = (body: string) => notifyAdmins(tx, { type: "MARKET_CASE_REVIEW", title: "A case refund didn't arrive", body: "The refund of " + formatCents(refund.amountCents) + " for a settled case didn't reach the buyer (" + refund.stripeRefundId + "). " + body, link: adminCasePath(c.id) });
  if (await tx.marketCase.findFirst({ where: { lineId: c.lineId, id: { not: c.id }, status: { notIn: [...FINISHED] } }, select: { id: true } })) {
    await tellAdmins("The buyer has another case open for the same item, so this one stays closed. The buyer still needs their money.");
    return true;
  }
  await tx.marketCase.update({ where: { id: c.id }, data: { status: "ESCALATED", escalatedAt: now, outcome: null, resolvedCents: null, resolvedBy: null, resolvedAt: null, marketRefundId: null } });
  await placePayoutHold(tx, { subOrderId: c.subOrderId, reason: "CASE", refId: c.id, note: "The refund for this case didn't reach the buyer.", by: "system", now });
  await tx.marketCaseMessage.create({ data: { caseId: c.id, authorRole: "SYSTEM", authorUserId: null, body: "The refund didn't reach the buyer's card, so our team is looking at this case again.", createdAt: now } });
  await marketAuditTx(tx, "market.case.reopened", { actor: "system", resource: "MarketCase", resourceId: c.id, metadata: { orderId: c.orderId, subOrderId: c.subOrderId, sellerId: c.sellerId, from: c.status, to: "ESCALATED", outcome: c.outcome, refundId: refund.id, stripeRefundId: refund.stripeRefundId, amountCents: refund.amountCents } });
  await notifyCase(tx, c, "REOPENED", ["BUYER", "SELLER"], now);
  await tellAdmins("The case is open again and its payout is on hold.");
  return true;
}
