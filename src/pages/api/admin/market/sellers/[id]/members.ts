import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { db } from "@/lib/db";
import { requireStaff } from "@/lib/analytics/admin-auth";
import { auditAs, auditBy, badInput, findAccount, requireMarketAdmin, sendRuleError, uniqueConflict } from "@/lib/market/admin-api";
import { OwnPartyError, auditRefusals } from "@/lib/market/party";
import { ONE_ACCOUNT_MESSAGE, accountRefShape, oneAccountRef } from "@/lib/market/seller-input";

// OWNER is not accepted: the owner is set when the seller is created and stays in step with Seller.ownerUserId.
const addSchema = z
  .object({ ...accountRefShape, role: z.enum(["MANAGER", "STAFF"]) })
  .strict()
  .refine(oneAccountRef, ONE_ACCOUNT_MESSAGE);
const removeSchema = z.object({ memberId: z.string().min(1).max(64) }).strict();
const withUser = { user: { select: { id: true, name: true, email: true } } };

// GET: the team. POST: add a manager or staff member, but never yourself. DELETE: remove one. Any admin.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  const sellerId = String(req.query.id);

  if (req.method !== "GET" && req.method !== "POST" && req.method !== "DELETE") {
    res.setHeader("Allow", "GET, POST, DELETE");
    return res.status(405).json({ error: "Method not allowed" });
  }
  if (req.method === "GET") {
    if (!(await requireStaff(req, res))) return;
    const seller = await db.seller.findUnique({ where: { id: sellerId }, select: { members: { orderBy: { createdAt: "asc" }, include: withUser } } });
    if (!seller) return res.status(404).json({ error: "That seller doesn't exist." });
    return res.status(200).json({ members: seller.members });
  }

  const actor = await requireMarketAdmin(req, res);
  if (!actor) return;

  if (req.method === "POST") {
    const parsed = addSchema.safeParse(req.body);
    if (!parsed.success) return badInput(res, parsed.error);
    const { role, ...ref } = parsed.data;
    const seller = await db.seller.findUnique({ where: { id: sellerId }, select: { status: true, isTest: true } });
    if (!seller) return res.status(404).json({ error: "That seller doesn't exist." });
    if (seller.status === "CLOSED") return res.status(409).json({ error: "This seller account is closed." });
    const account = await findAccount(ref);
    if (!account) return res.status(400).json({ error: "No account matches that. They need to sign up first." });
    let member;
    try {
      await auditRefusals(auditBy(req, actor), async () => {
        if (account.id === actor.id) throw new OwnPartyError("own_shop", "You can't add yourself to a shop's team. Ask another admin to do it.", "member_add", "Seller", sellerId);
      });
      member = await db.sellerMember.create({ data: { sellerId, userId: account.id, role }, include: withUser });
    } catch (err) {
      if (uniqueConflict(err) === null) return sendRuleError(res, err);
      return res.status(409).json({ error: "They're already on this team." });
    }
    await auditAs(req, actor, "market.seller.member_added", "Seller", sellerId, { memberId: member.id, userId: account.id, role, isTest: seller.isTest });
    return res.status(201).json({ member });
  }

  const parsed = removeSchema.safeParse(req.body);
  if (!parsed.success) return badInput(res, parsed.error);
  const member = await db.sellerMember.findFirst({ where: { id: parsed.data.memberId, sellerId }, include: { seller: { select: { isTest: true } } } });
  if (!member) return res.status(404).json({ error: "That person isn't on this team." });
  if (member.role === "OWNER") return res.status(409).json({ error: "The owner can't be removed." });
  const { count } = await db.sellerMember.deleteMany({ where: { id: member.id, sellerId, role: { not: "OWNER" } } });
  if (count === 0) return res.status(404).json({ error: "That person isn't on this team." });
  await auditAs(req, actor, "market.seller.member_removed", "Seller", sellerId, { memberId: member.id, userId: member.userId, role: member.role, isTest: member.seller.isTest });
  return res.status(200).json({ ok: true });
}
