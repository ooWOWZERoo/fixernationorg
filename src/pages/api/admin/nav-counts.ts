import type { NextApiRequest, NextApiResponse } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { needsAdmin } from "@/lib/market/case-admin-views";
import { countChargebackWork } from "@/lib/market/chargeback-views";
import { reviewsNeedingAdmin } from "@/lib/market/reviews";
import { withTerritoryRequests } from "@/lib/territory-requests";

const ADMIN_ROLES = ["ADMIN", "SUPER_ADMIN"];

// Counts of things waiting on an admin, keyed by sidebar link. Read-only.
// A count that fails to load is left out rather than failing the whole call.
async function safe(fn: () => Promise<number>): Promise<number | null> {
  try {
    return await fn();
  } catch {
    return null;
  }
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  const session = await getServerSession(req, res, authOptions);
  if (!session?.user || !ADMIN_ROLES.includes(session.user.adminRole)) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const db_ = withTerritoryRequests(db);
  const [applications, territoryRequests, contact, questions, groups, marketCases, marketDisputes, marketReviews] = await Promise.all([
    safe(() => db.userApplication.count({ where: { status: { in: ["PENDING", "SUBMITTED", "RESUBMITTED"] } } })),
    safe(() => db_.territoryRequest.count({ where: { status: "PENDING" } })),
    safe(() => db.contactMessage.count({ where: { status: "NEW" } })),
    safe(() => db.fixerQuestion.count({ where: { status: "NEW" } })),
    safe(() => db.groupRequest.count({ where: { status: "PENDING" } })),
    safe(() => db.marketCase.count({ where: needsAdmin(new Date()) })),
    safe(countChargebackWork),
    safe(() => reviewsNeedingAdmin()),
  ]);

  const counts: Record<string, number> = {};
  const set = (href: string, n: number | null) => {
    if (n !== null && n > 0) counts[href] = n;
  };
  set("/admin/applications", applications);
  set("/admin/territory-requests", territoryRequests);
  set("/admin/contact", contact);
  set("/admin/questions", questions);
  set("/admin/groups", groups);
  set("/admin/market/cases", marketCases);
  set("/admin/market/chargebacks", marketDisputes);
  set("/admin/market/reviews", marketReviews);

  return res.status(200).json({ counts });
}
