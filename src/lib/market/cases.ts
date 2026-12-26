// Buyer cases: opening one, moving it along, writing on it, and sending overdue ones to an admin.
// Every change takes the order's lock and moves the row only if it is still in the status it was read in.
// Nothing here refunds anybody or lifts a payout hold. case-decisions.ts does both when an admin decides.
import { Prisma, type MarketCase, type MarketCaseAuthor } from "@prisma/client";
import { db } from "@/lib/db";
import { checkRateLimit } from "@/lib/rate-limit";
import { marketAuditTx, type AuditBy } from "./audit-row";
import {
  CASE_LIMIT, FINISHED, MESSAGE_LIMIT, MESSAGE_MAX, PROPOSES, STATEMENT, buildSnapshot, canMessage, checkMove, checkOpen, mostCents, sellerDueAt, shareCents,
  type BuyerAction, type CaseAction, type CaseKind, type CasePolicy, type CaseSnapshot, type LineFacts, type SellerAction,
} from "./case-core";
import { notifyCase } from "./case-notify";
import { casePayout } from "./case-payout";
import { KIND_TEXT, adminCasePath, adminNotice, stepText } from "./case-text";
import { findOpenChargeback } from "./chargeback-check";
import { errorKind } from "./connect-errors";
import { latestProtection } from "./documents";
import { MarketRuleError } from "./errors";
import { isMarketEnabled } from "./flags";
import { checkShipment, type ShipmentInput } from "./fulfilment-core";
import { placePayoutHold } from "./holds";
import { lockOrder } from "./order-changes";
import { notifyAdmins, sendPendingMarketNotifications } from "./order-notify";
import { getPolicyNumber, getPolicySnapshot, type PolicyKey } from "./policy";
import { lineLeft, shippingLeft } from "./refund-core";
import { caseRefunds, progressOf } from "./refund-pieces";
import { returnTermsFrom } from "./return-terms";
import { getMarketRules } from "./rules";
import { formatCents } from "./terms-form";

type Tx = Prisma.TransactionClient;

const TX_OPTIONS = { timeout: 30_000, maxWait: 10_000 } as const;
const refuse = (code: string, message: string, status = 409) => new MarketRuleError(code, message, status);
const notFound = () => refuse("not_found", "Not found", 404);

/** Emails are saved with the change. They go out after it, and a failure here only delays them. */
export const sendEmails = (orderId: string) =>
  sendPendingMarketNotifications({ orderId }).catch((err) => console.error("[market] case email not sent yet:", orderId, errorKind(err)));

// ---- The policy in force ----

const unsetIsNull = (err: unknown): null => {
  if (err instanceof MarketRuleError && (err.code === "policy_not_configured" || err.code === "rules_not_configured")) return null;
  throw err;
};
const group = <K extends PolicyKey>(tx: Tx, keys: readonly K[]) => getPolicySnapshot(keys, tx).catch(unsetIsNull);

/** Read fresh. A value that isn't set leaves its part null, which keeps that kind of case off. */
export async function loadCasePolicy(tx: Tx = db): Promise<CasePolicy> {
  const sellerResponseHours = await getPolicyNumber("cases.sellerResponseHours", tx);
  const r = await group(tx, ["returns.windowDays", "returns.shippingPayer", "returns.restockingFeeBps"]);
  const p = await group(tx, ["protection.windowDays", "protection.claimCap"]);
  const rules = await getMarketRules(["autoDeliveryDays"], tx).catch(unsetIsNull);
  return {
    sellerResponseHours,
    returns: r && { windowDays: Number(r["returns.windowDays"]), shippingPayer: String(r["returns.shippingPayer"]), restockingFeeBps: Number(r["returns.restockingFeeBps"]) },
    protection: p && { windowDays: Number(p["protection.windowDays"]), claimCap: String(p["protection.claimCap"]) },
    autoDeliveryDays: rules?.autoDeliveryDays ?? null,
  };
}

// ---- What a case would be about ----

const withLines = { include: { lines: true } } as const;
const lineInclude = {
  booking: { select: { id: true, status: true, endAt: true, completedAt: true } },
  cases: { where: { status: { notIn: [...FINISHED] } }, select: { id: true } },
  subOrder: { include: { seller: { select: { displayName: true } }, order: { include: { payments: { where: { status: "PAID" } }, subOrders: withLines } } } },
} satisfies Prisma.MarketOrderLineInclude;
export type CaseLine = Prisma.MarketOrderLineGetPayload<{ include: typeof lineInclude }>;

/** Only the buyer's own lines. Anything else isn't found. */
export const loadCaseLines = (tx: Tx, where: { buyerId: string; lineId?: string; orderId?: string }): Promise<CaseLine[]> =>
  tx.marketOrderLine.findMany({ where: { id: where.lineId, subOrder: { order: { id: where.orderId, buyerId: where.buyerId } } }, include: lineInclude, orderBy: [{ subOrderId: "asc" }, { id: "asc" }] });

const NO_VISIT = ["PENDING_PAYMENT", "EXPIRED", "CANCELED_BY_BUYER", "CANCELED_BY_SELLER"];

/** What's left of the buyer's payments. A booking may only have had its deposit paid, so this can be less than the price. */
export const paymentsLeft = (l: CaseLine) => l.subOrder.order.payments.reduce((n, p) => n + p.totalCents - p.refundedCents, 0);

/** The same without tax. The second limit is for money that went back without a refund recorded on the items. */
export const beforeTaxLeft = (l: CaseLine) => {
  const paid = l.subOrder.order.payments.reduce((n, p) => n + p.totalCents - p.taxCents, 0);
  const back = l.subOrder.order.subOrders.reduce((n, s) => n + s.shippingRefundedCents + s.lines.reduce((m, x) => m + x.refundedCents, 0), 0);
  return Math.max(0, Math.min(paid - back, paymentsLeft(l)));
};

export function lineFacts(l: CaseLine, chargebackOpen: boolean): LineFacts {
  const { booking: b, subOrder: s } = l;
  return {
    type: l.type, partStatus: s.status, paidAt: s.order.paidAt, handlingDays: s.handlingDays, returnTerms: returnTermsFrom(l.termsSnapshot), deliveredAt: s.deliveredAt,
    serviceEndedAt: b && !NO_VISIT.includes(b.status) ? b.completedAt ?? b.endAt : null,
    leftCents: Math.min(lineLeft(l), beforeTaxLeft(l)), chargebackOpen, caseOpen: l.cases.length > 0,
  };
}

/** The most this case can ask for, and what `quantity` of the item cost, before tax. Never counts what another seller sold. */
export function caseAmounts(l: CaseLine, kind: CaseKind, quantity: number, claimCap: string | null): { usual: number; most: number } {
  const usual = shareCents({ paidCents: l.grossCents - l.discountCents, lineQuantity: l.quantity, quantity, leftCents: Math.min(lineLeft(l), beforeTaxLeft(l)) });
  const parts = l.subOrder.order.subOrders.filter((s) => s.id === l.subOrderId);
  const partLeft = parts.reduce((n, s) => n + shippingLeft(s) + s.lines.reduce((m, x) => m + lineLeft(x), 0), 0);
  return { usual, most: mostCents(kind, claimCap, { line: usual, part: Math.min(partLeft, beforeTaxLeft(l)) }) };
}

// ---- Opening ----

export interface OpenCaseInput {
  lineId: string;
  kind: CaseKind;
  quantity: number;
  statement: string;
  /** Before tax. Missing means what that many cost. */
  requestedCents?: number | null;
}

/** Everything that has to be true, read through one client. Asked once to find the order, and again under the lock. */
async function readyToOpen(tx: Tx, buyerId: string, input: OpenCaseInput, now: Date) {
  const [line] = await loadCaseLines(tx, { buyerId, lineId: input.lineId });
  if (!line) throw notFound();
  const { sellerId } = line.subOrder;
  if (await tx.seller.findFirst({ where: { id: sellerId, OR: [{ ownerUserId: buyerId }, { members: { some: { userId: buyerId } } }] }, select: { id: true } })) {
    throw refuse("own_shop", "You're on the team that sold this, so you can't open a case on it.", 403);
  }
  const policy = await loadCasePolicy(tx);
  const facts = lineFacts(line, (await findOpenChargeback(tx, line.subOrder.orderId)) !== null);
  const check = checkOpen(input.kind, facts, policy, now);
  if (!check.ok) throw refuse(check.code, check.message, check.code === "policy_not_configured" ? 503 : 409);
  if (!Number.isInteger(input.quantity) || input.quantity < 1 || input.quantity > line.quantity) throw refuse("bad_quantity", "Choose how many, from 1 to " + line.quantity + ".", 400);
  const snapshot = buildSnapshot(input.kind, facts, policy, check.window, now);
  const { usual, most } = caseAmounts(line, input.kind, input.quantity, snapshot.claimCap);
  const requestedCents = input.requestedCents ?? usual;
  if (!Number.isSafeInteger(requestedCents) || requestedCents < 1 || requestedCents > most) throw refuse("bad_amount", "You can ask for an amount above zero, up to what you paid for this.", 400);
  return { line, snapshot, requestedCents };
}

export function checkedText(text: string, min: number, max: number, what: string): string {
  const t = text.trim();
  // Postgres can't store this one. It can come along when text is pasted.
  if (t.includes("\u0000")) throw refuse("bad_text", what + " has a hidden character we can't save. Type it again instead of pasting it.", 400);
  if (t.length < min || t.length > max) throw refuse("text_length", what + " needs " + min + " to " + max + " characters.", 400);
  return t;
}

/** One at a time for each buyer. A lock of its own kind, so it can't be mistaken for an order's. Take it before the order's. */
const lockBuyer = (tx: Tx, buyerId: string) => tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext('mkt-case-open'), hashtext(${buyerId}))`;

/** The case, its payout hold, its audit entry and its notices are saved together, or none of them are. */
export async function openCase(a: { buyerId: string; input: OpenCaseInput; by: AuditBy; now?: Date }): Promise<{ id: string }> {
  const { buyerId, input, by } = a;
  const now = a.now ?? new Date();
  const statement = checkedText(input.statement, STATEMENT.min, STATEMENT.max, "Your description");
  const { line } = await readyToOpen(db, buyerId, input, now);
  const { orderId } = line.subOrder;
  let id: string;
  try {
    id = await db.$transaction(async (tx) => {
      await lockBuyer(tx, buyerId);
      await lockOrder(tx, orderId);
      const ready = await readyToOpen(tx, buyerId, input, now);
      // Counts the cases themselves, so a press that opened nothing costs nothing and the last 24 hours are always the last 24 hours.
      const recent = await tx.marketCase.count({ where: { buyerId, createdAt: { gt: new Date(now.getTime() - CASE_LIMIT.windowMs) } } });
      if (recent >= CASE_LIMIT.max) throw refuse("rate_limited", "You've opened " + CASE_LIMIT.max + " cases in the last day. Try again tomorrow, or get in touch with us.", 429);
      const { subOrder } = ready.line;
      const protection = input.kind === "RETURN" ? null : await latestProtection(tx);
      const c = await tx.marketCase.create({
        data: {
          orderId, subOrderId: subOrder.id, lineId: ready.line.id, bookingId: ready.line.booking?.id ?? null, buyerId, sellerId: subOrder.sellerId,
          kind: input.kind, quantity: input.quantity, buyerStatement: statement, requestedCents: ready.requestedCents,
          policySnapshot: ready.snapshot as unknown as Prisma.InputJsonValue, protectionDocumentId: protection?.id ?? null,
          sellerDueAt: sellerDueAt(now, ready.snapshot.sellerResponseHours), simulated: subOrder.order.simulated, createdAt: now,
        },
        select: { id: true, orderId: true, subOrderId: true },
      });
      await placePayoutHold(tx, { subOrderId: subOrder.id, reason: "CASE", refId: c.id, note: "The buyer opened a case: " + KIND_TEXT[input.kind].label + ".", by, now });
      await addMessage(tx, c.id, "SYSTEM", null, stepText("OPENED", null), now);
      await marketAuditTx(tx, "market.case.opened", {
        ...by, resource: "MarketCase", resourceId: c.id,
        metadata: { orderId, subOrderId: subOrder.id, sellerId: subOrder.sellerId, lineId: ready.line.id, kind: input.kind, quantity: input.quantity, requestedCents: ready.requestedCents, policy: ready.snapshot },
      });
      await notifyCase(tx, c, "OPENED", ["SELLER"], now);
      return c.id;
    }, TX_OPTIONS);
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") throw refuse("case_open", "You already have an open case for this item.");
    throw err;
  }
  await sendEmails(orderId);
  return { id };
}

export const addMessage = (tx: Tx, caseId: string, authorRole: MarketCaseAuthor, authorUserId: string | null, body: string, createdAt: Date) =>
  tx.marketCaseMessage.create({ data: { caseId, authorRole, authorUserId, body, createdAt }, select: { id: true } });

// ---- Moving it along ----

/** Whose case it is. Always part of the lookup, so another person's case isn't found. */
type Side = { side: "BUYER"; buyerId: string } | { side: "SELLER"; sellerId: string; userId: string } | { side: "SYSTEM" };
const mine = (s: Side): Prisma.MarketCaseWhereInput => (s.side === "BUYER" ? { buyerId: s.buyerId } : s.side === "SELLER" ? { sellerId: s.sellerId } : {});
const userOf = (s: Side) => (s.side === "BUYER" ? s.buyerId : s.side === "SELLER" ? s.userId : null);

async function lockCase(tx: Tx, caseId: string, who: Side) {
  const head = await tx.marketCase.findFirst({ where: { id: caseId, ...mine(who) }, select: { orderId: true } });
  if (!head) throw notFound();
  await lockOrder(tx, head.orderId);
  return tx.marketCase.findUniqueOrThrow({ where: { id: caseId } });
}

interface Step {
  caseId: string;
  action: CaseAction;
  who: Side;
  by: AuditBy | "system";
  now: Date;
  /** Written on the case as a message from whoever did it. */
  note?: string;
  cents?: number;
  data?: Prisma.MarketCaseUncheckedUpdateManyInput;
}

/** The most this case can still get, before tax, under the policy it was opened with. */
async function stillLeft(tx: Tx, c: MarketCase): Promise<number> {
  const [line] = await loadCaseLines(tx, { buyerId: c.buyerId, lineId: c.lineId });
  return line ? caseAmounts(line, c.kind, c.quantity, (c.policySnapshot as unknown as CaseSnapshot).claimCap).most : 0;
}

async function step(tx: Tx, a: Step): Promise<{ id: string; orderId: string }> {
  const { action, who, now } = a;
  const c = await lockCase(tx, a.caseId, who);
  // Its refund may be on its way at this moment. A decision that failed doesn't stop anybody.
  if (await tx.marketCaseDecision.findFirst({ where: { caseId: c.id, approvedAt: { not: null }, executedAt: null, failure: null }, select: { id: true } })) {
    throw refuse("being_decided", "Our team has decided this case and is finishing it now, so it can't be changed.");
  }
  // The same when one of its two refunds bounced and that one still has to be sent.
  const again = await tx.marketCaseDecision.findMany({ where: { caseId: c.id, executedAt: { not: null }, failure: null }, select: { refundNonce: true, approvedRefundCents: true } });
  if (again.length > 0 && !FINISHED.includes(c.status)) {
    const refunds = await caseRefunds(tx, c.orderId);
    if (again.some((d) => ["open", "part"].includes(progressOf(refunds, d).state))) throw refuse("being_decided", "Our team has decided this case and is finishing it now, so it can't be changed.");
  }
  const move = checkMove(c, action, who.side, now);
  if (!move.ok) throw refuse(move.code, move.message);
  if (action === "OFFER_PARTIAL" && !(Number.isSafeInteger(a.cents) && a.cents! > 0 && a.cents! < c.requestedCents)) {
    throw refuse("bad_amount", "A partial refund is more than zero and less than what the buyer asked for. To give all of it, agree to the refund instead.", 400);
  }
  // Some of it may have been refunded since the case was opened.
  const left = action === "ACCEPT_REFUND" || action === "OFFER_PARTIAL" ? await stillLeft(tx, c) : 0;
  if (action === "ACCEPT_REFUND" && left <= 0) throw refuse("refunded", "There's nothing left to refund on this case. Say no instead, and tell the buyer why.");
  if (action === "OFFER_PARTIAL" && a.cents! > left) throw refuse("bad_amount", "That's more than is left to refund. The most you can offer is " + formatCents(left) + ".", 400);
  const proposedOutcome = PROPOSES[action];
  const proposedCents = action === "ACCEPT_REFUND" ? Math.min(c.requestedCents, left) : action === "OFFER_PARTIAL" ? a.cents! : null;
  const { count } = await tx.marketCase.updateMany({
    where: { id: c.id, status: c.status, ...mine(who) },
    data: {
      ...a.data, status: move.to,
      ...(proposedOutcome ? { proposedOutcome, proposedCents } : {}),
      ...(who.side === "SELLER" && c.status === "OPEN" ? { sellerRespondedAt: now } : {}),
      ...(move.to === "ESCALATED" ? { escalatedAt: now } : {}),
    },
  });
  if (count !== 1) throw refuse("wrong_status", "This case has moved on. Reload the page to see where it is.");
  await addMessage(tx, c.id, "SYSTEM", null, stepText(action, proposedCents), now);
  // A millisecond later, so the note reads after what it explains.
  if (a.note) await addMessage(tx, c.id, who.side, userOf(who), a.note, new Date(now.getTime() + 1));
  await marketAuditTx(tx, "market.case." + action.toLowerCase(), {
    ...(a.by === "system" ? { actor: "system" as const } : a.by), resource: "MarketCase", resourceId: c.id,
    metadata: { orderId: c.orderId, subOrderId: c.subOrderId, sellerId: c.sellerId, from: c.status, to: move.to, ...(proposedOutcome ? { proposedOutcome, proposedCents } : {}), ...a.data },
  });
  await notifyCase(tx, c, action, who.side === "BUYER" ? ["SELLER"] : who.side === "SELLER" ? ["BUYER"] : ["BUYER", "SELLER"], now);
  const admin = adminNotice(action, await casePayout(tx, c.subOrderId));
  if (admin) await notifyAdmins(tx, { type: "MARKET_CASE_REVIEW", title: admin.title, body: admin.body, link: adminCasePath(c.id) });
  return { id: c.id, orderId: c.orderId };
}

export async function sellerRespond(a: { caseId: string; sellerId: string; userId: string; action: SellerAction; cents?: number; note?: string; by: AuditBy; now?: Date }): Promise<void> {
  const now = a.now ?? new Date();
  const needsNote = a.action === "DECLINE" || a.action === "APPROVE_RETURN";
  const note = needsNote || a.note?.trim() ? checkedText(a.note ?? "", 5, MESSAGE_MAX, a.action === "APPROVE_RETURN" ? "How to send it back" : a.action === "DECLINE" ? "Your reason" : "Your note") : undefined;
  const data = a.action === "RETURN_RECEIVED" ? { returnReceivedAt: now } : undefined;
  const { orderId } = await db.$transaction((tx) => step(tx, { caseId: a.caseId, action: a.action, who: { side: "SELLER", sellerId: a.sellerId, userId: a.userId }, by: a.by, now, note, cents: a.cents, data }), TX_OPTIONS);
  await sendEmails(orderId);
}

export async function buyerAct(a: { caseId: string; buyerId: string; action: BuyerAction; shipment?: ShipmentInput; by: AuditBy; now?: Date }): Promise<void> {
  const now = a.now ?? new Date();
  let data: Step["data"];
  if (a.action === "RETURN_SENT") {
    const s = checkShipment(a.shipment ?? { carrier: "", trackingNumber: "" });
    if (!s.ok) throw refuse("bad_tracking", s.error, 400);
    data = { returnCarrier: s.carrier, returnTracking: s.trackingNumber };
  }
  const { orderId } = await db.$transaction((tx) => step(tx, { caseId: a.caseId, action: a.action, who: { side: "BUYER", buyerId: a.buyerId }, by: a.by, now, data }), TX_OPTIONS);
  await sendEmails(orderId);
}

// ---- Messages ----

export async function postMessage(a: { caseId: string; who: Exclude<Side, { side: "SYSTEM" }>; body: string; now?: Date }): Promise<void> {
  const now = a.now ?? new Date();
  const body = checkedText(a.body, 1, MESSAGE_MAX, "Your message");
  const rl = await checkRateLimit("mkt-case-message:" + userOf(a.who), MESSAGE_LIMIT.max, MESSAGE_LIMIT.windowMs);
  if (!rl.allowed) throw refuse("rate_limited", "You've sent a lot of messages in the last hour. Wait a while and try again.", 429);
  const orderId = await db.$transaction(async (tx) => {
    const c = await lockCase(tx, a.caseId, a.who);
    if (!canMessage(c.status)) throw refuse("case_closed", "This case is closed, so you can't add to it.");
    await addMessage(tx, c.id, a.who.side, userOf(a.who), body, now);
    await notifyCase(tx, c, "MESSAGE", [a.who.side === "BUYER" ? "SELLER" : "BUYER"], now);
    return c.orderId;
  }, TX_OPTIONS);
  await sendEmails(orderId);
}

// ---- Overdue answers ----

export interface CaseSweepReport {
  /** The marketplace is switched off, so nothing was looked at. */
  off: boolean;
  due: number;
  escalated: number;
  /** One that went wrong. The next run tries it again. */
  failed: number;
  /** Returned items nobody has decided on. Admins were reminded, once for each. */
  reminded: number;
  more: boolean;
}

const RETURN_REMINDER = "market.case.return_waiting";

/**
 * Returned items still waiting for a decision after as many hours as the seller had to answer: no policy sets a time for
 * admins. The case doesn't move to ESCALATED, because the buyer could withdraw it from there with the item already gone.
 */
const waitingReturns = (now: Date, limit: number) => db.$queryRaw<{ id: string }[]>`
  SELECT c."id" FROM "MarketCase" c
  WHERE c."status" = 'RETURN_RECEIVED' AND c."returnReceivedAt" + (c."policySnapshot"->>'sellerResponseHours')::int * INTERVAL '1 hour' <= ${now}
    AND NOT EXISTS (SELECT 1 FROM "AuditLog" a WHERE a."action" = ${RETURN_REMINDER} AND a."resourceId" = c."id")
  ORDER BY c."returnReceivedAt", c."id" LIMIT ${limit}`;

/** False when somebody settled it, or another run got here first. The audit entry is what makes it once. */
async function remindAboutReturn(tx: Tx, caseId: string): Promise<boolean> {
  const c = await lockCase(tx, caseId, { side: "SYSTEM" });
  if (c.status !== "RETURN_RECEIVED" || (await tx.auditLog.findFirst({ where: { action: RETURN_REMINDER, resourceId: c.id }, select: { id: true } }))) return false;
  const notice = adminNotice("RETURN_WAITING", await casePayout(tx, c.subOrderId))!;
  await notifyAdmins(tx, { type: "MARKET_CASE_REVIEW", title: notice.title, body: notice.body, link: adminCasePath(c.id) });
  await marketAuditTx(tx, RETURN_REMINDER, { actor: "system", resource: "MarketCase", resourceId: c.id, metadata: { orderId: c.orderId, subOrderId: c.subOrderId, sellerId: c.sellerId, returnReceivedAt: c.returnReceivedAt?.toISOString() ?? null } });
  return true;
}

/** Sends every case the seller didn't answer in time to an admin, and reminds admins of returned items left waiting. Running it twice does nothing the second time. */
export async function sweepCases(opts: { now?: Date; limit?: number } = {}): Promise<CaseSweepReport> {
  const now = opts.now ?? new Date();
  const limit = opts.limit ?? 100;
  const report: CaseSweepReport = { off: false, due: 0, escalated: 0, failed: 0, reminded: 0, more: false };
  if (!(await isMarketEnabled())) return { ...report, off: true };
  const rows = await db.marketCase.findMany({ where: { status: "OPEN", sellerDueAt: { lte: now } }, orderBy: [{ sellerDueAt: "asc" }, { id: "asc" }], take: limit + 1, select: { id: true } });
  report.more = rows.length > limit;
  report.due = Math.min(rows.length, limit);
  for (const { id } of rows.slice(0, limit)) {
    try {
      await db.$transaction((tx) => step(tx, { caseId: id, action: "TIME_OUT", who: { side: "SYSTEM" }, by: "system", now }), TX_OPTIONS);
      report.escalated += 1;
    } catch (err) {
      // Somebody answered, withdrew or escalated it since the list was made.
      if (err instanceof MarketRuleError) continue;
      report.failed += 1;
      console.error("[market] case couldn't be sent to an admin:", id, errorKind(err));
    }
  }
  const returns = await waitingReturns(now, limit + 1);
  if (returns.length > limit) report.more = true;
  for (const { id } of returns.slice(0, limit)) {
    try {
      if (await db.$transaction((tx) => remindAboutReturn(tx, id), TX_OPTIONS)) report.reminded += 1;
    } catch (err) {
      report.failed += 1;
      console.error("[market] admins couldn't be reminded of a return:", id, errorKind(err));
    }
  }
  if (report.escalated > 0) await sendPendingMarketNotifications().catch((err) => console.error("[market] case emails not sent yet:", errorKind(err)));
  return report;
}
