// The launch gate: collects what the system can check by itself, and saves the Super Admin's sign-offs.
// It never turns a switch on or off.
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { marketAuditTx, type AuditBy } from "./audit-row";
import { documentUsable, latestBuyerTerms, latestSellerAgreement } from "./documents";
import { MarketRuleError } from "./errors";
import { marketEnv } from "./flags";
import { GATED_FLAGS, environmentName, isProduction, type MarketFlagKey } from "./flags-core";
import {
  GATE_TEXT, MIN_EVIDENCE, cleanStreak, gateEvidence, latestSignoffs, policyNeeds, signProblem, unsignedItems,
  type FeatureNeed, type GateFacts, type GateItem, type ItemEvidence, type PilotSeller,
} from "./gate-core";
import { loadSignoffs, lockGate } from "./gate-signoffs";
import { requirementList } from "./onboarding";
import { getPolicy, getPolicyNumber, loadPolicyStates } from "./policy";
import { runReadinessProbes, staticReadiness } from "./readiness";
import { loadDayRuns, yesterdayOf } from "./reconcile-runs";

async function loadFeatures(now: Date): Promise<FeatureNeed[]> {
  const inForce = { effectiveFrom: { lte: now }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }] };
  const [states, autoCancel, reserve, wait, categories] = await Promise.all([
    loadPolicyStates(),
    getPolicy("sla.autoCancel"),
    db.commercialTerms.findFirst({ where: { ...inForce, reserveBps: { gt: 0 } }, select: { id: true } }),
    db.commercialTerms.findFirst({ where: { ...inForce, holdDaysNewSeller: { gt: 0 } }, select: { id: true } }),
    db.marketCategory.findMany({ where: { active: true }, select: { requiresCredential: true } }),
  ]);
  return policyNeeds({
    set: new Set(states.filter((s) => s.configured).map((s) => s.key)),
    autoCancelOn: autoCancel.configured && autoCancel.value === true,
    termsReserve: reserve !== null, termsNewSellerWait: wait !== null,
    categoryNeedsCredential: categories.some((c) => Array.isArray(c.requiresCredential) && c.requiresCredential.length > 0),
  });
}

/** The pilot sellers: every real seller that's active. */
async function loadPilotSellers(agreementId: string | null): Promise<PilotSeller[]> {
  const sellers = await db.seller.findMany({
    where: { status: "ACTIVE", isTest: false },
    orderBy: { displayName: "asc" },
    select: {
      id: true, displayName: true, stripeAccountId: true, stripeDetailsSubmitted: true, stripeTransfersActive: true, stripeRequirementsDue: true, stripeSimulated: true, stripeSyncedAt: true,
      acceptances: { where: { documentId: agreementId ?? "" }, take: 1, select: { id: true } },
    },
  });
  return sellers.map((s) => ({
    id: s.id, displayName: s.displayName, acceptedLatest: agreementId !== null && s.acceptances.length > 0,
    detailsSubmitted: s.stripeDetailsSubmitted, transfersActive: s.stripeTransfersActive, requirementsDue: requirementList(s.stripeRequirementsDue).length,
    simulated: s.stripeSimulated, hasAccount: s.stripeAccountId !== null, syncedAt: s.stripeSyncedAt,
  }));
}

async function loadStreak(environment: string, now: Date): Promise<Pick<GateFacts, "streak" | "streakHas">> {
  const streak = cleanStreak(await loadDayRuns(environment, now), yesterdayOf(now).day);
  if (!streak.from || !streak.to) return { streak, streakHas: { refund: false, lostDispute: false, booking: false } };
  const during = { gte: new Date(streak.from), lt: new Date(Date.parse(streak.to) + 86_400_000) };
  const [refund, lostDispute, booking] = await Promise.all([
    db.marketRefund.findFirst({ where: { simulated: false, status: "SUCCEEDED", createdAt: during }, select: { id: true } }),
    db.marketChargeback.findFirst({ where: { simulated: false, lostAt: during }, select: { id: true } }),
    db.booking.findFirst({ where: { orderLine: { subOrder: { order: { simulated: false, paidAt: during } } } }, select: { id: true } }),
  ]);
  return { streak, streakHas: { refund: refund !== null, lostDispute: lostDispute !== null, booking: booking !== null } };
}

/** `probe` asks Stripe two read-only questions, and only on production. */
export async function loadGateEvidence({ probe, now = new Date() }: { probe: boolean; now?: Date }): Promise<ItemEvidence[]> {
  const env = marketEnv();
  const environment = environmentName(env);
  const production = isProduction(env);
  const [agreement, terms] = await Promise.all([latestSellerAgreement(), latestBuyerTerms()]);
  const [drills, reconcileDays, streak, features, sellers, total, withoutAcceptance, probes] = await Promise.all([
    db.marketDrillRun.findMany({ where: { environment }, select: { seq: true, drill: true, result: true, simulated: true, stripeMode: true } }),
    getPolicyNumber("launch.reconcileDays"),
    loadStreak(environment, now),
    loadFeatures(now),
    loadPilotSellers(agreement?.id ?? null),
    db.marketOrder.count(),
    db.marketOrder.count({ where: { acceptances: { none: {} } } }),
    production && probe ? runReadinessProbes() : null,
  ]);
  return gateEvidence({
    now, production, drills, reconcileDays, ...streak, keyMode: staticReadiness().keyMode, probes,
    documents: { sellerAgreement: agreement && { version: agreement.version, usable: documentUsable(agreement) }, buyerTerms: terms && { version: terms.version, usable: documentUsable(terms) } },
    orders: { total, withoutAcceptance }, features, sellers,
  });
}

export interface SignoffView {
  status: "SIGNED" | "WITHDRAWN";
  evidence: string;
  reference: string | null;
  rollbackTarget: string | null;
  signedBy: string;
  signedAt: string;
}
export interface GateItemView extends ItemEvidence {
  title: string;
  confirms: string;
  latest: SignoffView | null;
  history: SignoffView[];
}
export interface GateView {
  environment: string;
  production: boolean;
  unsigned: GateItem[];
  /** Gated switches that are on here although not everything is signed. Nothing turns them off by itself. */
  onWithoutSignoff: MarketFlagKey[];
  items: GateItemView[];
}

export async function loadGate(opts: { probe: boolean; now?: Date }): Promise<GateView> {
  const env = marketEnv();
  const environment = environmentName(env);
  const production = isProduction(env);
  const [evidence, rows, switchedOn] = await Promise.all([
    loadGateEvidence(opts), loadSignoffs(db, environment),
    db.setting.findMany({ where: { key: { in: [...GATED_FLAGS] }, value: "1" }, select: { key: true } }),
  ]);
  const unsigned = unsignedItems(rows, environment);
  const people = await db.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.signedBy))] } }, select: { id: true, name: true, email: true } });
  const who = new Map(people.map((p) => [p.id, p.name ?? p.email]));
  const view = (r: (typeof rows)[number]): SignoffView => ({
    status: r.status, evidence: r.evidence, reference: r.reference, rollbackTarget: r.rollbackTarget, signedBy: who.get(r.signedBy) ?? r.signedBy, signedAt: r.signedAt.toISOString(),
  });
  const latest = latestSignoffs(rows, environment);
  return {
    environment, production, unsigned,
    onWithoutSignoff: production && unsigned.length > 0 ? GATED_FLAGS.filter((key) => switchedOn.some((s) => s.key === key)) : [],
    items: evidence.map((e) => {
      const last = latest.get(e.item);
      return { ...e, ...GATE_TEXT[e.item], latest: last ? view(last) : null, history: rows.filter((r) => r.item === e.item).map(view) };
    }),
  };
}

export interface SignInput {
  item: GateItem;
  evidence: string;
  reference: string | null;
  rollbackTarget: string | null;
  by: AuditBy & { actor: { id: string; adminRole: string | null | undefined } };
}

const superOnly = (a: SignInput) => {
  if (a.by.actor.adminRole !== "SUPER_ADMIN") throw new MarketRuleError("gate_super_admin_only", "Only a Super Admin can sign the launch gate.", 403);
};

async function append(tx: Prisma.TransactionClient, a: SignInput, status: "SIGNED" | "WITHDRAWN", checks: ItemEvidence["checks"]): Promise<void> {
  const environment = environmentName(marketEnv());
  const row = await tx.marketGateSignoff.create({
    data: {
      item: a.item, environment, status, evidence: a.evidence.trim(), reference: a.reference?.trim() || null, rollbackTarget: a.rollbackTarget?.trim() || null,
      autoCheck: checks as unknown as Prisma.InputJsonValue, signedBy: a.by.actor.id,
    },
  });
  await marketAuditTx(tx, status === "SIGNED" ? "market.gate.signed" : "market.gate.withdrawn", {
    actor: { id: a.by.actor.id, email: a.by.actor.email }, ip: a.by.ip, resource: "MarketGateSignoff", resourceId: row.id, metadata: { item: a.item, environment },
  });
}

/** Signs one item on this site. Refused while anything the system can check is red. */
export async function signGateItem(a: SignInput, now = new Date()): Promise<void> {
  superOnly(a);
  const evidence = (await loadGateEvidence({ probe: a.item === 3, now })).find((e) => e.item === a.item)!;
  const problem = signProblem(evidence, a);
  if (problem) throw new MarketRuleError("gate_not_ready", problem, 400);
  await db.$transaction(async (tx) => {
    await lockGate(tx);
    await append(tx, a, "SIGNED", evidence.checks);
  });
}

/** Takes a sign-off back. Nothing is switched off by this. */
export async function withdrawGateItem(a: SignInput): Promise<void> {
  superOnly(a);
  if (a.evidence.trim().length < MIN_EVIDENCE) throw new MarketRuleError("reason_needed", "Say why, in at least " + MIN_EVIDENCE + " characters.", 400);
  await db.$transaction(async (tx) => {
    await lockGate(tx);
    const environment = environmentName(marketEnv());
    if (latestSignoffs(await loadSignoffs(tx, environment), environment).get(a.item)?.status !== "SIGNED") throw new MarketRuleError("not_signed", "That item isn't signed. Reload the page.");
    await append(tx, { ...a, reference: null, rollbackTarget: null }, "WITHDRAWN", []);
  });
}
