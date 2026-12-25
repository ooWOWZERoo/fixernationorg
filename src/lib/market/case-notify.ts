// Tells the other side about each step of a case: a notice on the site, and an email saved to go out
// after the transaction commits. The email says what happened and links to the case, nothing more.
import type { Prisma } from "@prisma/client";
import { HOUR_MS } from "./case-core";
import { buyerCasePath, noticeText, sellerCasePath, type CaseNoticeStep } from "./case-text";

type Tx = Prisma.TransactionClient;

export interface CaseHead {
  id: string;
  orderId: string;
  subOrderId: string;
}

/** Most steps happen once per case. Messages don't, so each side gets at most one email an hour about those. A case that came back is decided again, and that's news too. */
const refFor = (caseId: string, step: CaseNoticeStep, now: Date) => caseId + ":" + step + (step === "MESSAGE" || step === "REOPENED" || step.startsWith("DECIDED_") ? ":" + Math.floor(now.getTime() / HOUR_MS) : "");

export async function notifyCase(tx: Tx, c: CaseHead, step: CaseNoticeStep, to: readonly ("BUYER" | "SELLER")[], now: Date): Promise<void> {
  const { buyerId, seller } = await tx.marketCase.findUniqueOrThrow({ where: { id: c.id }, select: { buyerId: true, seller: { select: { displayName: true, ownerUserId: true } } } });
  for (const side of to) {
    const text = noticeText(step, side, seller.displayName);
    if (!text) continue;
    const buyer = side === "BUYER";
    await tx.notification.create({ data: { userId: buyer ? buyerId : seller.ownerUserId, type: "MARKET_CASE", title: text.title, body: text.body, link: (buyer ? buyerCasePath : sellerCasePath)(c.id) } });
    await tx.marketNotification.createMany({
      data: [{ kind: buyer ? "BUYER_CASE" : "SELLER_CASE", ref: refFor(c.id, step, now), orderId: c.orderId, subOrderId: c.subOrderId, nextAttemptAt: now }],
      skipDuplicates: true,
    });
  }
}
