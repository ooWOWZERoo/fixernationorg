// What people do about a bank dispute: say which seller it's about, write the evidence, and answer
// the bank. Submitting and accepting can't be undone, so each one is claimed on our side first and
// only one request can ever send it. The routes check who may do what.
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { marketAuditTx, type AuditBy } from "./audit-row";
import { CLAIM_MS, DISPUTE_POLICIES, checkAllocation, checkAnswer, isInOurFavor, isInquiry, isUnanswered, stageOf } from "./chargeback-core";
import { carryOn, chargebackFacts, loadChargeback, matchHolds, noticeAdmins, policyOf, sendChargebackEmails, setAllocations, syncChargeback, type Chargeback } from "./chargebacks";
import { errorKind, isRefusal, refusalText } from "./connect-errors";
import { MarketRuleError } from "./errors";
import { EVIDENCE_MAX_CHARS, SELLER_EVIDENCE, buildEvidence, cleanEvidence, draftOf, evidenceLength, fullEvidence, loadEvidenceFacts, type EvidenceDraft } from "./evidence";
import { getGateway, type StripeGateway } from "./gateway";
import { idempotencyKeyFor } from "./gateway/guards";
import type { DisputeEvidence, DisputeInfo } from "./gateway/types";
import { lockOrder } from "./order-changes";
import { getPolicySnapshot } from "./policy";
import { TX_OPTIONS, assertSameMode } from "./transfers";

type Tx = Prisma.TransactionClient;
type LoadGateway = () => Promise<StripeGateway>;

const refuse = (code: string, message: string, status = 409) => new MarketRuleError(code, message, status);
const notFound = () => refuse("not_found", "That dispute doesn't exist.", 404);

async function change<T>(id: string, fn: (tx: Tx, c: Chargeback) => Promise<T>): Promise<T> {
  const head = await db.marketChargeback.findUnique({ where: { id }, select: { orderId: true } });
  if (!head) throw notFound();
  return db.$transaction(async (tx) => {
    await lockOrder(tx, head.orderId);
    return fn(tx, await loadChargeback(tx, id));
  }, TX_OPTIONS);
}

/** The orders among these that this person bought or sold. */
export async function ownOrders(tx: Pick<Tx, "marketOrder">, orderIds: string[], userId: string): Promise<Set<string>> {
  const own = await tx.marketOrder.findMany({ where: { id: { in: orderIds }, OR: [{ buyerId: userId }, { subOrders: { some: { seller: { OR: [{ ownerUserId: userId }, { members: { some: { userId } } }] } } } }] }, select: { id: true } });
  return new Set(own.map((o) => o.id));
}
/** An admin who bought or sold the order leaves it to somebody else, as with buyer cases. */
export const isOwnDispute = async (tx: Pick<Tx, "marketOrder">, orderId: string, userId: string): Promise<boolean> => (await ownOrders(tx, [orderId], userId)).size > 0;
async function notOwn(tx: Tx, c: Chargeback, by: AuditBy): Promise<void> {
  if (await isOwnDispute(tx, c.orderId, by.actor.id ?? "")) throw refuse("own_dispute", "You're the buyer or on the seller's team for this order, so another admin has to handle it.", 403);
}

// ---- Which seller it's about ----

export async function allocateChargeback(a: { id: string; amounts: { subOrderId: string; amountCents: number }[]; by: AuditBy }, loadGateway: LoadGateway = getGateway): Promise<void> {
  const orderId = await change(a.id, async (tx, c) => {
    await notOwn(tx, c, a.by);
    if (c.lostAt) throw refuse("already_booked", "The loss is already in the ledger, so this can't be changed any more.");
    if (isInOurFavor(c.stripeStatus)) throw refuse("wrong_status", "This dispute is over, so there's nothing to divide.");
    if (c.reversals.length > 0) throw refuse("already_recovering", "Money is already being taken back for this dispute, so this can't be changed any more.");
    const problem = checkAllocation(c.amountCents, c.order.subOrders.map((s) => s.id), a.amounts);
    if (problem) throw refuse("bad_allocation", problem, 400);
    const fresh = await setAllocations(tx, c, a.amounts, a.by.actor.id ?? "unknown");
    await matchHolds(tx, fresh, a.by, new Date());
    await marketAuditTx(tx, "market.chargeback.allocated", { ...a.by, resource: "MarketChargeback", resourceId: c.id, metadata: { ...chargebackFacts(c), shares: fresh.allocations.map((s) => ({ subOrderId: s.subOrderId, amountCents: s.amountCents, sellerShareCents: s.sellerShareCents })) } });
    return c.orderId;
  });
  // One that was lost already was only waiting for this. The daily run does it when Stripe can't be reached now.
  await loadGateway().then((g) => carryOn(g, a.id, "system")).then(() => sendChargebackEmails(orderId)).catch((err) => console.error("[market] dispute not carried on:", a.id, errorKind(err)));
}

// ---- The evidence ----

/** Evidence stays off until the owner has set both times (OD12). */
const evidencePolicy = () => getPolicySnapshot(["disputes.sellerEvidenceHours", "disputes.submitBufferHours"]);

function mustBeOpen(c: Chargeback, now: Date): void {
  const check = checkAnswer("submit", c, now);
  if (!check.ok) throw refuse(check.code, check.message);
  if (c.decision) throw refuse("already_decided", "Evidence is being sent for this dispute right now.");
}

const sent = (json: unknown) => json as Prisma.InputJsonValue;

/** What the order says, for an admin to start from. It has the buyer's details in it. */
export const prefillEvidence = (a: { id: string; by: AuditBy }): Promise<DisputeEvidence> =>
  change(a.id, async (tx, c) => {
    await notOwn(tx, c, a.by);
    return buildEvidence(await loadEvidenceFacts(tx, { orderId: c.orderId, draft: draftOf(c.evidenceDraft) }));
  });

/** Saves the draft here and at Stripe. The bank doesn't see it. */
export async function saveEvidence(a: { id: string; fields: DisputeEvidence; version: number; by: AuditBy; now?: Date }, loadGateway: LoadGateway = getGateway): Promise<{ version: number; atStripe: boolean }> {
  const now = a.now ?? new Date();
  await evidencePolicy();
  const fields = cleanEvidence(a.fields);
  const characters = evidenceLength(fields);
  if (characters === 0) throw refuse("evidence_empty", "There's nothing to save yet.", 400);
  if (characters > EVIDENCE_MAX_CHARS) throw refuse("evidence_too_long", "All the text together can be up to " + EVIDENCE_MAX_CHARS.toLocaleString("en-US") + " characters. This is " + characters.toLocaleString("en-US") + ".", 400);
  const gateway = await loadGateway();
  const saved = await change(a.id, async (tx, c) => {
    await notOwn(tx, c, a.by);
    assertSameMode(gateway, c.simulated);
    mustBeOpen(c, now);
    const draft = draftOf(c.evidenceDraft);
    if (draft.version !== a.version) throw refuse("evidence_changed", "Somebody else saved this evidence while you were writing. Copy your text, reload the page and try again.");
    const next: EvidenceDraft = { ...draft, version: draft.version + 1, fields };
    await tx.marketChargeback.update({ where: { id: c.id }, data: { evidenceDraft: sent(next) } });
    await marketAuditTx(tx, "market.chargeback.evidence_saved", { ...a.by, resource: "MarketChargeback", resourceId: c.id, metadata: { ...chargebackFacts(c), version: next.version, characters, fields: Object.keys(fields) } });
    return { version: next.version, disputeId: c.stripeDisputeId };
  });
  try {
    await gateway.saveDisputeEvidence({ disputeId: saved.disputeId, evidence: fullEvidence(fields), idempotencyKey: idempotencyKeyFor("evidence", a.id, saved.version) });
    return { version: saved.version, atStripe: true };
  } catch (err) {
    // It's safe here, and submitting sends all of it again.
    console.error("[market] dispute draft not saved at Stripe:", a.id, errorKind(err));
    return { version: saved.version, atStripe: false };
  }
}

/** What the seller knows about it. The admin's text isn't touched: they decide what goes to the bank. */
export async function saveSellerEvidence(a: { id: string; sellerId: string; text: string; by: AuditBy; now?: Date }): Promise<void> {
  const now = a.now ?? new Date();
  const text = a.text.trim();
  if (text.length < SELLER_EVIDENCE.min || text.length > SELLER_EVIDENCE.max) throw refuse("text_length", "Write between " + SELLER_EVIDENCE.min + " and " + SELLER_EVIDENCE.max.toLocaleString("en-US") + " characters.", 400);
  await change(a.id, async (tx, c) => {
    const part = c.order.subOrders.find((s) => s.sellerId === a.sellerId);
    const share = c.allocations.find((x) => x.subOrderId === part?.id);
    if (!part || (c.allocations.length > 0 && !share?.amountCents)) throw notFound();
    if (stageOf(c.stripeStatus) !== "respond" || c.evidenceSubmittedAt || c.decision) throw refuse("wrong_status", "This dispute isn't waiting for an answer any more.");
    if (!c.sellerDueAt) throw refuse("policy_not_configured", "We're not taking evidence here yet. Contact support if you have something to tell us.", 503);
    if (now >= c.sellerDueAt) throw refuse("overdue", "The time to send us something about this dispute is over.");
    const draft = draftOf(c.evidenceDraft);
    const first = !draft.seller[part.id];
    await tx.marketChargeback.update({ where: { id: c.id }, data: { evidenceDraft: sent({ ...draft, seller: { ...draft.seller, [part.id]: { text, at: now.toISOString() } } }) } });
    await marketAuditTx(tx, "market.chargeback.evidence_saved", { ...a.by, resource: "MarketChargeback", resourceId: c.id, metadata: { ...chargebackFacts(c), subOrderId: part.id, sellerId: a.sellerId, characters: text.length } });
    if (first) await noticeAdmins(tx, c.id, "A seller answered about a dispute", part.seller.displayName + " told us what they know. It's on the dispute page, for you to add to the evidence.");
  });
}

// ---- Answering the bank ----

export interface AnswerRequest {
  id: string;
  /** What the confirmation said. */
  expectedCents: number;
  by: AuditBy;
  now?: Date;
}

/**
 * Saves the decision before Stripe is asked, so two people pressing a button at once send one answer.
 * One that was cut off can be taken up again after a while: the sync before this has just shown
 * that Stripe is still waiting for it.
 */
async function claim(a: AnswerRequest, action: "submit" | "accept", gateway: StripeGateway, check: (c: Chargeback) => void | Promise<void>): Promise<{ c: Chargeback; at: Date }> {
  const now = a.now ?? new Date();
  return change(a.id, async (tx, c) => {
    await notOwn(tx, c, a.by);
    assertSameMode(gateway, c.simulated);
    const allowed = checkAnswer(action, c, now);
    if (!allowed.ok) throw refuse(allowed.code, allowed.message);
    if (c.decidedAt && now.getTime() - c.decidedAt.getTime() < CLAIM_MS) throw refuse("already_running", "This is already being sent. Give it two minutes, then reload the page.");
    if (a.expectedCents !== c.amountCents) throw refuse("amount_changed", "The disputed amount changed since you looked. Reload the page.");
    await check(c);
    await tx.marketChargeback.update({ where: { id: c.id }, data: { decision: action === "submit" ? "CHALLENGE" : "ACCEPT", decidedAt: now, decidedBy: a.by.actor.id ?? "unknown" } });
    return { c, at: now };
  });
}

/** Nothing was sent, so it can be tried again. */
async function unclaim(id: string, at: Date): Promise<void> {
  await change(id, async (tx, c) => {
    if (c.decidedAt?.getTime() !== at.getTime() || c.evidenceSubmittedAt || c.closedAt) return;
    // Stripe remembers its answer to a request, so the next one needs a key of its own.
    const draft = draftOf(c.evidenceDraft);
    await tx.marketChargeback.update({ where: { id }, data: { decision: null, decidedAt: null, decidedBy: null, evidenceDraft: sent({ ...draft, version: draft.version + 1 }) } });
  });
}

async function send(gateway: StripeGateway, a: AnswerRequest, claimed: { c: Chargeback; at: Date }, notSent: string, ask: () => Promise<DisputeInfo>): Promise<void> {
  let reply: DisputeInfo;
  try {
    reply = await ask();
  } catch (err) {
    console.error("[market] dispute answer not sent:", a.id, errorKind(err));
    if (!isRefusal(err)) throw refuse("answer_unclear", "Stripe didn't give a clear answer, so we don't know yet if this went through. Wait two minutes, then sync the dispute before you try again.", 502);
    await unclaim(a.id, claimed.at);
    throw refuse("stripe_refused", "It wasn't sent. " + refusalText(err), 502);
  }
  // The reply can be an old one Stripe repeats, so what the dispute says now counts. A question that became a dispute was answered.
  const now = await gateway.retrieveDispute(claimed.c.stripeDisputeId).catch(() => reply);
  if (isUnanswered(now, draftOf(claimed.c.evidenceDraft).sentBefore ?? 0) && isInquiry(now.status) === claimed.c.isInquiry) {
    await unclaim(a.id, claimed.at);
    throw refuse("not_sent", notSent, 502);
  }
  // The audit entry and everything about the money follow from what Stripe says now.
  await syncChargeback(gateway, claimed.c.stripeDisputeId, { by: a.by }).catch((err) => console.error("[market] dispute not synced after its answer:", a.id, errorKind(err)));
}

async function fresh(gateway: StripeGateway, id: string): Promise<void> {
  const c = await db.marketChargeback.findUnique({ where: { id }, select: { stripeDisputeId: true, simulated: true } });
  if (!c) throw notFound();
  assertSameMode(gateway, c.simulated);
  await syncChargeback(gateway, c.stripeDisputeId);
}

/** Sends the saved evidence to the bank. Once, for good. */
export async function submitEvidence(a: AnswerRequest & { version: number }, loadGateway: LoadGateway = getGateway): Promise<void> {
  await evidencePolicy();
  const gateway = await loadGateway();
  await fresh(gateway, a.id);
  const claimed = await claim(a, "submit", gateway, (c) => {
    const draft = draftOf(c.evidenceDraft);
    if (evidenceLength(draft.fields) === 0) throw refuse("evidence_empty", "Save some evidence first.");
    if (draft.version !== a.version) throw refuse("evidence_changed", "The evidence changed since you looked. Read it again before you send it.");
  });
  const { version, fields } = draftOf(claimed.c.evidenceDraft);
  await send(gateway, a, claimed, "It wasn't sent. Stripe says the bank is still waiting for an answer. Your draft is still here, so reload the page and send it again.", () => gateway.submitDisputeEvidence({ disputeId: claimed.c.stripeDisputeId, evidence: fullEvidence(fields), idempotencyKey: idempotencyKeyFor("disputesubmit", a.id, version) }));
}

/** Gives the dispute up. The bank keeps the money, so who pays has to be known first. */
export async function acceptLoss(a: AnswerRequest, loadGateway: LoadGateway = getGateway): Promise<void> {
  const gateway = await loadGateway();
  await fresh(gateway, a.id);
  const claimed = await claim(a, "accept", gateway, (c) => {
    const policy = policyOf(c);
    if (DISPUTE_POLICIES.slice(0, 2).some((k) => policy[k] === null)) throw refuse("policy_not_configured", "Set who pays for a lost dispute and when money is taken back on the Policy page first.", 503);
    if (c.allocations.length === 0) throw refuse("not_allocated", "Say how much belongs to each seller first.");
  });
  const { version } = draftOf(claimed.c.evidenceDraft);
  await send(gateway, a, claimed, "The loss wasn't accepted. Stripe says the bank is still waiting for an answer. Reload the page and try again.", () => gateway.closeDispute({ disputeId: claimed.c.stripeDisputeId, idempotencyKey: idempotencyKeyFor("disputeclose", a.id, version) }));
}

