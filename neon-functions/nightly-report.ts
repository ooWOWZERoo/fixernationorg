import { Pool } from "pg";
import { parseTriggerDelivery } from "@neon/functions/triggers";

// Read-only nightly count of applications by status, plus how many drafts are
// past their expiry time. It changes nothing and logs counts only (no names or emails).
const pool = new Pool({ connectionString: process.env.DATABASE_URL?.replace(/sslmode=[a-z-]+/, "sslmode=verify-full"), max: 1 });

export default async function handler(request: Request): Promise<Response> {
  const parsed = await parseTriggerDelivery(request);
  if (!parsed.ok) {
    return new Response(parsed.error, { status: parsed.error === "invalid_body" ? 400 : 401 });
  }
  if (parsed.invocation.type !== "schedule") {
    return new Response("schedule deliveries only", { status: 400 });
  }

  const byStatus = await pool.query<{ status: string; n: number }>(
    `SELECT "status"::text AS status, COUNT(*)::int AS n FROM "UserApplication" GROUP BY 1 ORDER BY 1`
  );
  const expired = await pool.query<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM "UserApplication" WHERE "status"::text = 'DRAFT' AND "draftExpiresAt" < now()`
  );

  const report = {
    scheduledAt: parsed.invocation.data.scheduledAt,
    applicationsByStatus: Object.fromEntries(byStatus.rows.map((r) => [r.status, r.n])),
    expiredDrafts: expired.rows[0]?.n ?? 0,
  };
  console.log(JSON.stringify(report));
  return Response.json(report);
}
