// Buyer cases: opening one, moving it along, writing on it, and sending overdue ones to an admin.
// Every change takes the order's lock and moves the row only if it is still in the status it was read in.
// Nothing here refunds anybody or lifts a payout hold. case-decisions.ts does both when an admin decides.
import { Prisma, type MarketCaseAuthor } from "@prisma/client";
import { db } from "@/lib/db";
import { checkRateLimit } from "@/lib/rate-limit";
import { marketAuditTx, type AuditBy } from "./audit-row";
import {
  CASE_LIMIT, FINISHED, MESSAGE_LIMIT, MESSAGE_MAX, PROPOSES, STATEMENT, buildSnapshot, canMessage, checkMove, checkOpen, mostCents, sellerDueAt, shareCents,
  type BuyerAction, type CaseAction, type CaseKind, type CasePolicy, type LineFacts, type SellerAction,
} from "./case-core";
import { notifyCase } from "./case-notify";
import { KIND_TEXT, adminCasePath, stepText } from "./case-text";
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
import { getMarketRules } from "./rules";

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

export function lineFacts(l: CaseLine, chargebackOpen: boolean): LineFacts {
  const { booking: b, subOrder: s } = l;
  return {
    type: l.type, partStatus: s.status, paidAt: s.order.paidAt, handlingDays: s.handlingDays, deliveredAt: s.deliveredAt,
    serviceEndedAt: b && !NO_VISIT.includes(b.status) ? b.completedAt ?? b.endAt : null,
    leftCents: Math.min(lineLeft(l), paymentsLeft(l)), chargebackOpen, caseOpen: l.cases.length > 0,
  };
}

/** The most this case can ask for, and what `quantity` of the item cost. */
export function caseAmounts(l: CaseLine, kind: CaseKind, quantity: number, claimCap: string | null): { usual: number; most: number } {
  const usual = shareCents({ paidCents: l.grossCents - l.discountCents, lineQuantity: l.quantity, quantity, leftCents: Math.min(lineLeft(l), paymentsLeft(l)) });
  const all = l.subOrder.order.subOrders.reduce((n, s) => n + shippingLeft(s) + s.lines.reduce((m, x) => m + lineLeft(x), 0), 0);
  return { usual, most: mostCents(kind, claimCap, { line: usual, order: Math.min(all, paymentsLeft(l)) }) };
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

/** Everything that has to be true, read through one client. Asked once before the rate limit and again under the lock. */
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
  if (t.length < min || t.length > max) throw refuse("text_length", what + " needs " + min + " to " + max + " characters.", 400);
  return t;
}

/** The case, its payout hold, its audit entry and its notices are saved together, or none of them are. */
export async function openCase(a: { buyerId: string; input: OpenCaseInput; by: AuditBy; now?: Date }): Promise<{ id: string }> {
  const { buyerId, input, by } = a;
  const now = a.now ?? new Date();
  const statement = checkedText(input.statement, STATEMENT.min, STATEMENT.max, "Your description");
  // First without a lock, so a case that can't be opened doesn't use up one of the day's five.
  const { line } = await readyToOpen(db, buyerId, input, now);
  const rl = await checkRateLimit("mkt-case-open:" + buyerId, CASE_LIMIT.max, CASE_LIMIT.windowMs);
  if (!rl.allowed) throw refuse("rate_limited", "You've opened " + CASE_LIMIT.max + " cases in the last day. Try again tomorrow, or get in touch with us.", 429);
  const { orderId } = line.subOrder;
  let id: string;
  try {
    id = await db.$transaction(async (tx) => {
      await lockOrder(tx, orderId);
      const ready = await readyToOpen(tx, buyerId, input, now);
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

async function step(tx: Tx, a: Step): Promise<{ id: string; orderId: string }> {
  const { action, who, now } = a;
  const c = await lockCase(tx, a.caseId, who);
  // Its refund may be on its way at this moment. A decision that failed doesn't stop anybody.
  if (await tx.marketCaseDecision.findFirst({ where: { caseId: c.id, approvedAt: { not: null }, executedAt: null, failure: null }, select: { id: true } })) {
    throw refuse("being_decided", "Our team has decided this case and is finishing it now, so it can't be changed.");
  }
  const move = checkMove(c, action, who.side, now);
  if (!move.ok) throw refuse(move.code, move.message);
  if (action === "OFFER_PARTIAL" && !(Number.isSafeInteger(a.cents) && a.cents! > 0 && a.cents! < c.requestedCents)) {
    throw refuse("bad_amount", "A partial refund is more than zero and less than what the buyer asked for. To give all of it, agree to the refund instead.", 400);
  }
  const proposedOutcome = PROPOSES[action];
  const proposedCents = action === "ACCEPT_REFUND" ? c.requestedCents : action === "OFFER_PARTIAL" ? a.cents! : null;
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
  const admin = ADMIN_NOTICE[action];
  if (admin) await notifyAdmins(tx, { type: "MARKET_CASE_REVIEW", title: admin.title, body: admin.body, link: adminCasePath(c.id) });
  return { id: c.id, orderId: c.orderId };
}

/** The steps somebody on our side has to act on. */
const ADMIN_NOTICE: Partial<Record<CaseAction, { title: string; body: string }>> = {
  ESCALATE: { title: "A marketplace case needs a decision", body: "The buyer asked us to step in. The payout for this part of the order is on hold." },
  TIME_OUT: { title: "A marketplace case needs a decision", body: "The seller didn't answer in time. The payout for this part of the order is on hold." },
  ACCEPT_REFUND: { title: "A seller agreed to refund a case", body: "Nothing has been refunded yet. The payout for this part of the order is on hold." },
  WITHDRAW: { title: "A buyer withdrew their case", body: "The payout hold it placed is still there, and an admin has to release it." },
};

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
  more: boolean;
}

/** Sends every case the seller didn't answer in time to an admin. Running it twice does nothing the second time. */
export async function sweepCases(opts: { now?: Date; limit?: number } = {}): Promise<CaseSweepReport> {
  const now = opts.now ?? new Date();
  const limit = opts.limit ?? 100;
  const report: CaseSweepReport = { off: false, due: 0, escalated: 0, failed: 0, more: false };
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
  if (report.escalated > 0) await sendPendingMarketNotifications().catch((err) => console.error("[market] case emails not sent yet:", errorKind(err)));
  return report;
}
