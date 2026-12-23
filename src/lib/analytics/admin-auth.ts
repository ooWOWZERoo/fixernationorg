import type { NextApiRequest, NextApiResponse } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";

export interface AdminActor {
  id: string | null;
  email: string | null;
  adminRole: "ADMIN" | "SUPER_ADMIN";
}

/**
 * Server-side staff check for every Insights API, on top of the middleware
 * gate on /api/admin. Responds 403 itself and returns null when not allowed.
 */
export async function requireStaff(
  req: NextApiRequest,
  res: NextApiResponse,
  opts: { superAdminOnly?: boolean } = {},
): Promise<AdminActor | null> {
  const session = await getServerSession(req, res, authOptions);
  const role = session?.user?.adminRole;
  if (!session || (role !== "ADMIN" && role !== "SUPER_ADMIN") || (opts.superAdminOnly && role !== "SUPER_ADMIN")) {
    res.status(403).json({ error: "Forbidden" });
    return null;
  }
  return { id: session.user.id ?? null, email: session.user.email ?? null, adminRole: role };
}
