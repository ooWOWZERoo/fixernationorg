import type { NextApiRequest, NextApiResponse } from "next";
import { getServerSession } from "next-auth";
import { z } from "zod";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { logAction, getClientIp } from "@/lib/audit";
import { grantAdminTestBookOrder, AdminGrantBookOrderError } from "@/lib/book-orders";

const ADMIN_ROLES = ["ADMIN", "SUPER_ADMIN"];

const Schema = z.object({
  email: z.string().trim().email("A valid email is required"),
  priceId: z.string().min(1, "Choose a book"),
});

// Lets an admin exercise the full book-purchase path -- fulfillment, the free
// gift membership, the purchase-receipt journey -- against an EXISTING
// account, with no real payment and no Stripe involvement. Unlike
// grant-membership.ts (which only creates brand-new accounts), this
// deliberately requires an existing user: it's for testing as yourself or a
// dedicated QA account, not onboarding a real customer.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const session = await getServerSession(req, res, authOptions);
  if (!session || !ADMIN_ROLES.includes(session.user.adminRole)) {
    return res.status(403).json({ error: "Forbidden" });
  }

  const parsed = Schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.errors[0]?.message ?? "Invalid input" });
  }
  const { email, priceId } = parsed.data;

  const user = await db.user.findFirst({
    where: { email: { equals: email, mode: "insensitive" } },
    select: { id: true, email: true },
  });
  if (!user) {
    return res.status(404).json({
      error: `No account exists for ${email}. This tool is for testing against an existing account -- register one first (or use a dedicated QA account).`,
    });
  }

  let result: { bookOrderId: string; productName: string };
  try {
    result = await grantAdminTestBookOrder({ userId: user.id, priceId });
  } catch (err) {
    if (err instanceof AdminGrantBookOrderError) {
      return res.status(400).json({ error: err.message });
    }
    console.error("[admin/book-orders/grant] failed:", err);
    return res.status(500).json({ error: "Couldn't create the test order." });
  }

  await logAction({
    actorId: session.user.id,
    actorEmail: session.user.email,
    action: "book_order.admin_test_grant",
    resource: "BookOrder",
    resourceId: result.bookOrderId,
    metadata: { targetEmail: user.email, priceId, productName: result.productName },
    ip: getClientIp(req),
  });

  return res.status(201).json({
    ok: true,
    bookOrderId: result.bookOrderId,
    productName: result.productName,
    email: user.email,
  });
}
