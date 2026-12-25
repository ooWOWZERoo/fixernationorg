// Shared start for the case routes. Cases follow the marketplace switch: with it off, these don't exist.
import type { NextApiRequest, NextApiResponse } from "next";
import { getServerSession } from "next-auth";
import { z } from "zod";
import { getClientIp } from "@/lib/audit";
import { authOptions } from "@/lib/auth";
import type { AuditBy } from "./audit-row";
import { BUYER_ACTIONS, CASE_KINDS, MESSAGE_MAX, SELLER_ACTIONS, STATEMENT, type CaseKind } from "./case-core";
import { shipmentBody } from "./fulfilment-api";
import { requireMarketApi } from "./gate";

const cents = z.number().int().min(1).max(100_000_000);

export const openBody = z.object({
  lineId: z.string().min(1).max(64),
  kind: z.enum(CASE_KINDS as [CaseKind, ...CaseKind[]]),
  quantity: z.number().int().min(1).max(100_000),
  statement: z.string().max(STATEMENT.max + 100),
  requestedCents: cents.nullish(),
}).strict();
export const messageBody = z.object({ body: z.string().max(MESSAGE_MAX + 100) }).strict();
export const buyerActionBody = z.object({ action: z.enum(BUYER_ACTIONS), shipment: shipmentBody.optional() }).strict();
export const respondBody = z.object({ action: z.enum(SELLER_ACTIONS), cents: cents.optional(), note: z.string().max(MESSAGE_MAX + 100).optional() }).strict();

/** Method and marketplace switch. Sends the refusal itself and returns false. */
export async function caseRoute(req: NextApiRequest, res: NextApiResponse, methods: string[]): Promise<boolean> {
  res.setHeader("Cache-Control", "private, no-store");
  if (!methods.includes(req.method ?? "")) {
    res.setHeader("Allow", methods.join(", "));
    res.status(405).json({ error: "Method not allowed" });
    return false;
  }
  return requireMarketApi(req, res);
}

export async function requireUser(req: NextApiRequest, res: NextApiResponse): Promise<{ userId: string; email: string | null } | null> {
  const session = await getServerSession(req, res, authOptions);
  if (session?.user?.id) return { userId: session.user.id, email: session.user.email ?? null };
  res.status(401).json({ error: "Please sign in." });
  return null;
}

export const caseBy = (req: NextApiRequest, who: { userId: string; email: string | null }): AuditBy => ({ actor: { id: who.userId, email: who.email }, ip: getClientIp(req) });
export const pageParam = (v: unknown): number => (typeof v === "string" && /^[1-9]\d{0,3}$/.test(v) ? Number(v) : 1);
