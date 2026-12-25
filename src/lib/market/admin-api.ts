// Shared pieces of the marketplace admin handlers.
import type { NextApiRequest, NextApiResponse } from "next";
import { Prisma } from "@prisma/client";
import type { z } from "zod";
import { getClientIp } from "@/lib/audit";
import { requireStaff, type AdminActor } from "@/lib/analytics/admin-auth";
import { db } from "@/lib/db";
import { marketAudit } from "./audit";
import type { AuditBy } from "./audit-row";
import { MarketRuleError } from "./errors";

export type MarketAdmin = AdminActor & { id: string };

/** Staff check for handlers that record who made a change. */
export async function requireMarketAdmin(req: NextApiRequest, res: NextApiResponse, opts: { superAdminOnly?: boolean } = {}): Promise<MarketAdmin | null> {
  const actor = await requireStaff(req, res, opts);
  if (!actor) return null;
  if (!actor.id) {
    res.status(403).json({ error: "Forbidden" });
    return null;
  }
  return { ...actor, id: actor.id };
}

export function auditBy(req: NextApiRequest, actor: AdminActor): AuditBy {
  return { actor: { id: actor.id, email: actor.email }, ip: getClientIp(req) };
}

/** Writes after the change. For money, consent and access changes use marketAuditTx inside the transaction instead. */
export function auditAs(req: NextApiRequest, actor: MarketAdmin, action: string, resource: string, resourceId: string, metadata: Record<string, unknown>): Promise<void> {
  return marketAudit(action, { ...auditBy(req, actor), resource, resourceId, metadata });
}

/** Sends the first validation message. */
export function badInput(res: NextApiResponse, error: z.ZodError): void {
  const issue = error.issues[0];
  const field = issue?.path.join(".");
  res.status(400).json({ error: issue ? (field ? field + ": " : "") + issue.message : "Please check the form." });
}

/** Turns a refused rule into its response. Anything else is rethrown. */
export function sendRuleError(res: NextApiResponse, err: unknown): void {
  if (err instanceof MarketRuleError) {
    res.status(err.status).json({ error: err.message, code: err.code });
    return;
  }
  throw err;
}

/** The column a unique-constraint error names, or null when it is some other error. */
export function uniqueConflict(err: unknown): string | null {
  if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== "P2002") return null;
  return JSON.stringify(err.meta ?? {});
}

/** Finds an existing account by id or email. Emails keep the case they were registered with, so fall back to ignoring case. */
export async function findAccount(ref: { userId?: string; email?: string }): Promise<{ id: string } | null> {
  if (ref.userId) return db.user.findUnique({ where: { id: ref.userId }, select: { id: true } });
  const email = ref.email?.trim();
  if (!email) return null;
  const exact = await db.user.findUnique({ where: { email }, select: { id: true } });
  if (exact) return exact;
  const similar = await db.user.findMany({ where: { email: { equals: email, mode: "insensitive" } }, select: { id: true, email: true } });
  // The database match treats _ as a wildcard, so compare again here.
  const matches = similar.filter((u) => u.email.toLowerCase() === email.toLowerCase());
  return matches.length === 1 ? { id: matches[0].id } : null;
}
