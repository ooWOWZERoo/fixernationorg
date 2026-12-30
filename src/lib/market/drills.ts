// Saves the results of the launch drills. Append-only: a wrong result is corrected by adding another one.
import type { MarketDrillResult, MarketDrillRun } from "@prisma/client";
import { db } from "@/lib/db";
import { marketAuditTx, type AuditBy } from "./audit-row";
import type { DrillId } from "./drills-core";
import { MarketRuleError } from "./errors";
import { getMarketFlags, marketEnv } from "./flags";
import { environmentName, isLiveModeAllowed, isProduction } from "./flags-core";

export const listDrillRuns = (): Promise<MarketDrillRun[]> => db.marketDrillRun.findMany({ orderBy: { seq: "desc" }, take: 500 });

/** Super Admin only. The site, the Stripe mode and whether it was simulated are worked out here. The person recording it can't choose them. */
export async function recordDrill(a: { drill: DrillId; result: MarketDrillResult; orderRef: string | null; notes: string; by: AuditBy & { actor: { id: string; adminRole: string | null | undefined } } }): Promise<MarketDrillRun> {
  if (a.by.actor.adminRole !== "SUPER_ADMIN") throw new MarketRuleError("drill_super_admin_only", "Only a Super Admin can record a drill.", 403);
  const orderRef = a.orderRef?.trim() || null;
  if (a.result === "PASS" && !orderRef) throw new MarketRuleError("order_needed", "Add the order it was run on. A pass needs one.", 400);
  const order = orderRef ? await db.marketOrder.findUnique({ where: { id: orderRef }, select: { simulated: true, paidAt: true, payments: { where: { paidAt: { not: null } }, select: { stripeCheckoutSessionId: true } } } }) : null;
  if (orderRef && !order) throw new MarketRuleError("order_unknown", "There's no marketplace order with that id on this site.", 400);
  if (a.result === "PASS" && !order?.paidAt) throw new MarketRuleError("order_unpaid", "That order was never paid, so it can't prove a drill.", 400);
  const { stripeMode } = await getMarketFlags();
  const environment = environmentName(marketEnv());
  // An order doesn't say which mode it was paid in, but Stripe puts it in the id of every checkout.
  if (a.result === "PASS" && (stripeMode === "live" || isProduction(marketEnv())) && !(isLiveModeAllowed(marketEnv()) && order && !order.simulated && order.payments.length > 0 && order.payments.every((p) => p.stripeCheckoutSessionId?.startsWith("cs_live_")))) {
    throw new MarketRuleError("order_not_live", "Stripe is in live mode here, so a pass needs an order that was paid with a real card on the production site.", 400);
  }
  const simulated = stripeMode === "simulated" || order?.simulated === true;
  return db.$transaction(async (tx) => {
    const run = await tx.marketDrillRun.create({ data: { drill: a.drill, result: a.result, orderRef, notes: a.notes.trim(), environment, stripeMode, simulated, ranBy: a.by.actor.id } });
    await marketAuditTx(tx, "market.drill.recorded", { ...a.by, resource: "MarketDrillRun", resourceId: run.id, metadata: { drill: a.drill, result: a.result, orderId: orderRef, environment, stripeMode, simulated } });
    return run;
  });
}
