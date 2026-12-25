import type { NextApiRequest, NextApiResponse } from "next";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { db } from "@/lib/db";
import { requireStaff } from "@/lib/analytics/admin-auth";
import { auditBy, badInput, findAccount, requireMarketAdmin, uniqueConflict } from "@/lib/market/admin-api";
import { createSellerTx } from "@/lib/market/create-seller";
import { ONE_ACCOUNT_MESSAGE, accountRefShape, oneAccountRef, sellerProfileShape } from "@/lib/market/seller-input";

const PAGE_SIZE = 50;

const querySchema = z.object({
  q: z.string().trim().max(120).optional(),
  status: z.enum(["DRAFT", "ACTIVE", "SUSPENDED", "CLOSED"]).optional(),
  test: z.enum(["only", "hide"]).optional(),
  page: z.coerce.number().int().min(1).max(10000).default(1),
});

const createSchema = z
  .object({
    ...accountRefShape,
    displayName: sellerProfileShape.displayName,
    slug: sellerProfileShape.slug,
    tier: sellerProfileShape.tier.optional(),
    bio: sellerProfileShape.bio.optional(),
    logoUrl: sellerProfileShape.logoUrl.optional(),
    timezone: sellerProfileShape.timezone.optional(),
  })
  .strict()
  .refine(oneAccountRef, ONE_ACCOUNT_MESSAGE);

// GET: search sellers. POST: create a seller for an existing account. Any admin.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "GET") {
    if (!(await requireStaff(req, res))) return;
    const parsed = querySchema.safeParse(req.query);
    if (!parsed.success) return badInput(res, parsed.error);
    const { q, status, test, page } = parsed.data;
    const contains = { contains: q, mode: "insensitive" as const };
    const where: Prisma.SellerWhereInput = {
      ...(status ? { status } : {}),
      ...(test ? { isTest: test === "only" } : {}),
      ...(q ? { OR: [{ displayName: contains }, { slug: contains }, { owner: { OR: [{ email: contains }, { name: contains }] } }] } : {}),
    };
    const [total, sellers] = await Promise.all([
      db.seller.count({ where }),
      db.seller.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
        skip: (page - 1) * PAGE_SIZE,
        take: PAGE_SIZE,
        select: {
          id: true,
          displayName: true,
          slug: true,
          status: true,
          tier: true,
          isTest: true,
          stripeDetailsSubmitted: true,
          stripeTransfersActive: true,
          stripeSimulated: true,
          agreementAcceptedVersion: true,
          createdAt: true,
          owner: { select: { id: true, name: true, email: true } },
          _count: { select: { members: true } },
        },
      }),
    ]);
    return res.status(200).json({ sellers, total, page, pageSize: PAGE_SIZE });
  }

  if (req.method === "POST") {
    const actor = await requireMarketAdmin(req, res);
    if (!actor) return;
    const parsed = createSchema.safeParse(req.body);
    if (!parsed.success) return badInput(res, parsed.error);
    const { userId, email, ...profile } = parsed.data;
    const owner = await findAccount({ userId, email });
    if (!owner) return res.status(400).json({ error: "No account matches that. The owner needs to sign up first." });

    let seller;
    try {
      seller = await db.$transaction((tx) => createSellerTx(tx, { ...profile, ownerUserId: owner.id, createdByAdminId: actor.id }, auditBy(req, actor)));
    } catch (err) {
      const conflict = uniqueConflict(err);
      if (conflict === null) throw err;
      return res.status(409).json({ error: conflict.includes("slug") ? "Another seller already uses that web address." : "That person already owns a seller account." });
    }
    return res.status(201).json({ seller });
  }

  res.setHeader("Allow", "GET, POST");
  return res.status(405).json({ error: "Method not allowed" });
}
