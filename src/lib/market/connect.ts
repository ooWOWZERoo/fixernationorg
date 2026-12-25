// Stripe Connect setup for a seller. Status is read from Stripe when someone
// asks (on return, from the seller page, or by an admin), not from webhooks.
import { Prisma, type Seller } from "@prisma/client";
import { db } from "@/lib/db";
import { siteOrigin } from "@/lib/site-origin";
import { approvedPreviewOrigin, isPreview } from "../../../scripts/preview-safety.cjs";
import { marketAudit, type MarketActor } from "./audit";
import { connectProblem, errorKind, type ConnectProblem } from "./connect-errors";
import { MarketRuleError } from "./errors";
import { getGateway, type StripeGateway } from "./gateway";
import { idempotencyKeyFor } from "./gateway/guards";
import type { ConnectAccountInfo } from "./gateway/types";
import { requirementList } from "./onboarding";

export interface ConnectActor {
  actor: MarketActor;
  ip: string | null;
}

/** Only this site's own https origin, and in Preview only this project's Preview host. */
function connectUrls(sellerId: string): { returnUrl: string; refreshUrl: string } {
  const configured = new URL(siteOrigin());
  if (configured.protocol !== "https:") throw new Error("Stripe return links need an https site address.");
  const origin = isPreview() ? approvedPreviewOrigin(configured.origin) : configured.origin;
  const query = "?sellerId=" + encodeURIComponent(sellerId);
  return { returnUrl: origin + "/account/seller/connect/return" + query, refreshUrl: origin + "/account/seller/connect/refresh" + query };
}

export async function isSimulatedGateway(): Promise<boolean> {
  try {
    return (await getGateway()).kind === "simulated";
  } catch {
    return false;
  }
}

function accountData(info: ConnectAccountInfo) {
  return {
    stripeDetailsSubmitted: info.detailsSubmitted,
    stripeTransfersActive: info.transfersActive,
    stripeRequirementsDue: info.requirementsDue as Prisma.InputJsonValue,
    stripeSyncedAt: new Date(),
  };
}

/** Creates the seller's account if it has none this gateway can use. A simulated account is replaced by a real one, never the reverse. */
async function ensureAccount(gateway: StripeGateway, seller: Seller, by: ConnectActor): Promise<string> {
  const simulated = gateway.kind === "simulated";
  if (seller.stripeAccountId && seller.stripeSimulated === simulated) return seller.stripeAccountId;
  if (seller.stripeAccountId && simulated) {
    throw new MarketRuleError("connect_mode_mismatch", "This seller already has a real Stripe account, so simulated setup isn't available.");
  }
  const info = await gateway.createConnectAccount({ sellerId: seller.id, idempotencyKey: idempotencyKeyFor("acct", seller.id) });
  // Matching on the account we read keeps two clicks at once from overwriting each other.
  const { count } = await db.seller.updateMany({
    where: { id: seller.id, stripeAccountId: seller.stripeAccountId },
    data: { stripeAccountId: info.id, stripeSimulated: simulated, ...accountData(info) },
  });
  if (count === 0) {
    const now = await db.seller.findUniqueOrThrow({ where: { id: seller.id }, select: { stripeAccountId: true } });
    if (now.stripeAccountId === info.id) return info.id;
    throw new MarketRuleError("connect_conflict", "Someone else just changed this seller's Stripe setup. Reload and try again.");
  }
  await marketAudit("market.connect.account_created", {
    ...by, resource: "Seller", resourceId: seller.id,
    metadata: { accountId: info.id, simulated, replacedSimulated: seller.stripeAccountId !== null, isTest: seller.isTest },
  });
  return info.id;
}

/** Returns the page to send the owner to. In simulated mode this finishes setup and points straight at the return page. */
export async function startConnect(seller: Seller, by: ConnectActor): Promise<{ url: string; simulated: boolean }> {
  const urls = connectUrls(seller.id);
  const gateway = await getGateway();
  const simulated = gateway.kind === "simulated";
  const accountId = await ensureAccount(gateway, seller, by);
  // Links work once, so every click needs its own key.
  const link = await gateway.createAccountLink({ accountId, ...urls, idempotencyKey: idempotencyKeyFor("acctlink", seller.id, Date.now()) });
  await marketAudit(simulated ? "market.simulated.onboarding" : "market.connect.link_created", {
    ...by, resource: "Seller", resourceId: seller.id, metadata: { accountId, simulated, isTest: seller.isTest },
  });
  return { url: link.url, simulated };
}

/** Reads the account from Stripe and stores what it says. Does nothing for a seller with no account. */
export async function refreshConnect(seller: Seller, by: ConnectActor): Promise<Seller> {
  if (!seller.stripeAccountId) return seller;
  const gateway = await getGateway();
  if (seller.stripeSimulated !== (gateway.kind === "simulated")) {
    throw new MarketRuleError(
      "connect_mode_mismatch",
      seller.stripeSimulated
        ? "This seller has a simulated Stripe account, and simulated mode is off. The owner needs to set up a real one."
        : "This seller has a real Stripe account, and the site is in simulated mode, so it can't be checked.",
    );
  }
  const info = await gateway.retrieveAccount(seller.stripeAccountId);
  await db.seller.updateMany({ where: { id: seller.id, stripeAccountId: seller.stripeAccountId }, data: accountData(info) });
  const changed =
    info.detailsSubmitted !== seller.stripeDetailsSubmitted ||
    info.transfersActive !== seller.stripeTransfersActive ||
    [...info.requirementsDue].sort().join() !== requirementList(seller.stripeRequirementsDue).sort().join();
  if (changed) {
    await marketAudit("market.connect.status_changed", {
      ...by, resource: "Seller", resourceId: seller.id,
      metadata: { detailsSubmitted: info.detailsSubmitted, transfersActive: info.transfersActive, requirementsDue: info.requirementsDue.length, simulated: seller.stripeSimulated, isTest: seller.isTest },
    });
  }
  return db.seller.findUniqueOrThrow({ where: { id: seller.id } });
}

/** Logs the kind of failure and returns what may be shown. */
export function reportConnectProblem(where: string, err: unknown): ConnectProblem {
  const problem = connectProblem(err);
  if (problem.status >= 500) console.error("[market] " + where + " failed:", errorKind(err));
  return problem;
}
