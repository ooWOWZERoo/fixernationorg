// A seller's weekly hours and changed days. Every query is scoped by the seller's id, and every change
// is audited in its own transaction.
import type { AvailabilityException, AvailabilityRule, Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { marketAuditTx } from "./audit-row";
import { MAX_EXCEPTIONS, MAX_RULES, DAY_NAMES, clashingRule, hoursText, type ExceptionInput, type RuleInput } from "./availability-core";
import { MarketRuleError } from "./errors";
import type { Who } from "./seller-listings";
import { localDay } from "./slots-core";

export interface RuleView extends RuleInput {
  id: string;
}
export interface ExceptionView {
  id: string;
  date: string;
  closed: boolean;
  startMinute: number | null;
  endMinute: number | null;
}

/** A date column comes back as UTC midnight of the stored day. */
export const storedDay = (d: Date): string => d.toISOString().slice(0, 10);
export const dayColumn = (day: string): Date => new Date(day + "T00:00:00.000Z");

const ruleView = (r: AvailabilityRule): RuleView => ({ id: r.id, weekday: r.weekday, startMinute: r.startMinute, endMinute: r.endMinute, active: r.active });
const exceptionView = (e: AvailabilityException): ExceptionView => ({ id: e.id, date: storedDay(e.date), closed: e.closed, startMinute: e.startMinute, endMinute: e.endMinute });

/** Changes to one seller's hours and bookings take turns. Not the "market-seller:" lock, which payouts hold. */
export async function lockSellerCalendar(tx: Prisma.TransactionClient, sellerId: string): Promise<void> {
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${"market-booking:" + sellerId}))`;
}

/** Weekly hours, and changed days from today on. */
export async function loadAvailability(seller: { id: string; timezone: string }, now = new Date()): Promise<{ rules: RuleView[]; exceptions: ExceptionView[] }> {
  const [rules, exceptions] = await Promise.all([
    db.availabilityRule.findMany({ where: { sellerId: seller.id }, orderBy: [{ weekday: "asc" }, { startMinute: "asc" }, { id: "asc" }] }),
    db.availabilityException.findMany({ where: { sellerId: seller.id, date: { gte: dayColumn(localDay(seller.timezone, now)) } }, orderBy: { date: "asc" } }),
  ]);
  return { rules: rules.map(ruleView), exceptions: exceptions.map(exceptionView) };
}

const audit = (tx: Prisma.TransactionClient, { ctx, ip }: Who, action: string, resource: string, resourceId: string, metadata: Record<string, unknown>) =>
  marketAuditTx(tx, "market.availability." + action, { actor: { id: ctx.userId, email: ctx.email }, resource, resourceId, ip, metadata: { sellerId: ctx.seller.id, isTest: ctx.seller.isTest, ...metadata } });

const ruleNotFound = () => new MarketRuleError("hours_not_found", "Those hours don't exist any more.", 404);

function refuseClash(rule: RuleInput, others: AvailabilityRule[]): void {
  const clash = clashingRule(rule, others);
  if (clash) throw new MarketRuleError("hours_overlap", "Those hours overlap with " + hoursText(clash.startMinute, clash.endMinute) + " on " + DAY_NAMES[clash.weekday] + ". Change one of them.");
}

export function createRule(who: Who, input: RuleInput): Promise<RuleView> {
  const sellerId = who.ctx.seller.id;
  return db.$transaction(async (tx) => {
    await lockSellerCalendar(tx, sellerId);
    const others = await tx.availabilityRule.findMany({ where: { sellerId } });
    if (others.length >= MAX_RULES) throw new MarketRuleError("too_many_hours", "You can have up to " + MAX_RULES + " sets of hours. Delete one first.");
    refuseClash(input, others);
    const created = await tx.availabilityRule.create({ data: { ...input, sellerId } });
    await audit(tx, who, "rule_added", "AvailabilityRule", created.id, { to: input });
    return ruleView(created);
  });
}

export function updateRule(who: Who, id: string, input: RuleInput): Promise<RuleView> {
  const sellerId = who.ctx.seller.id;
  return db.$transaction(async (tx) => {
    await lockSellerCalendar(tx, sellerId);
    const all = await tx.availabilityRule.findMany({ where: { sellerId } });
    const before = all.find((r) => r.id === id);
    if (!before) throw ruleNotFound();
    refuseClash(input, all.filter((r) => r.id !== id));
    const done = await tx.availabilityRule.updateMany({ where: { id, sellerId }, data: input });
    if (done.count !== 1) throw ruleNotFound();
    const { id: _id, ...from } = ruleView(before);
    await audit(tx, who, "rule_changed", "AvailabilityRule", id, { from, to: input });
    return { id, ...input };
  });
}

export function deleteRule(who: Who, id: string): Promise<void> {
  const sellerId = who.ctx.seller.id;
  return db.$transaction(async (tx) => {
    await lockSellerCalendar(tx, sellerId);
    const before = await tx.availabilityRule.findFirst({ where: { id, sellerId } });
    if (!before) throw ruleNotFound();
    await tx.availabilityRule.deleteMany({ where: { id, sellerId } });
    const { id: _id, ...from } = ruleView(before);
    await audit(tx, who, "rule_deleted", "AvailabilityRule", id, { from });
  });
}

export function createException(who: Who, input: ExceptionInput, now = new Date()): Promise<ExceptionView> {
  const { id: sellerId, timezone } = who.ctx.seller;
  return db.$transaction(async (tx) => {
    await lockSellerCalendar(tx, sellerId);
    if (input.date < localDay(timezone, now)) throw new MarketRuleError("date_past", "That date has already passed.", 400);
    const date = dayColumn(input.date);
    if (await tx.availabilityException.findFirst({ where: { sellerId, date }, select: { id: true } })) {
      throw new MarketRuleError("date_taken", "You've already changed that date. Remove the first change, then add this one.");
    }
    const upcoming = await tx.availabilityException.count({ where: { sellerId, date: { gte: dayColumn(localDay(timezone, now)) } } });
    if (upcoming >= MAX_EXCEPTIONS) throw new MarketRuleError("too_many_dates", "You can change up to " + MAX_EXCEPTIONS + " upcoming dates. Remove one first.");
    const created = await tx.availabilityException.create({ data: { ...input, date, sellerId } });
    await audit(tx, who, "date_added", "AvailabilityException", created.id, { to: input });
    return exceptionView(created);
  });
}

export function deleteException(who: Who, id: string): Promise<void> {
  const sellerId = who.ctx.seller.id;
  return db.$transaction(async (tx) => {
    await lockSellerCalendar(tx, sellerId);
    const before = await tx.availabilityException.findFirst({ where: { id, sellerId } });
    if (!before) throw new MarketRuleError("date_not_found", "That change doesn't exist any more.", 404);
    await tx.availabilityException.deleteMany({ where: { id, sellerId } });
    const { id: _id, ...from } = exceptionView(before);
    await audit(tx, who, "date_removed", "AvailabilityException", id, { from });
  });
}
