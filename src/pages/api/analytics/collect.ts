import type { NextApiRequest, NextApiResponse } from "next";
import { db } from "@/lib/db";
import { loadConfig, ingest, recordFailure } from "@/lib/analytics/store";
import { parseRequest } from "@/lib/analytics/request";
import { SESSION_COOKIE, VISITOR_COOKIE, VISITOR_COOKIE_MAX_AGE_S } from "@/lib/analytics/session";

// Public, first-party collection endpoint. It answers 204 to everything,
// including requests it ignores, so the page never waits on it, never shows an
// error and never learns why a request was skipped. Failures are written to the
// ingest failure log (admin health panel), never to the visitor.

export const config = { api: { bodyParser: { sizeLimit: "16kb" } } };

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  // DELETE is the opt-out: it removes the analytics cookies the browser cannot
  // clear itself (they are HttpOnly). Safe to call at any time.
  if (req.method === "DELETE") {
    const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
    res.setHeader("Set-Cookie", [
      `${VISITOR_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure}`,
      `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure}`,
    ]);
    return res.status(204).end();
  }
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST, DELETE");
    return res.status(405).end();
  }
  try {
    const settings = await loadConfig(db);
    const now = new Date();
    const parsed = await parseRequest(req, settings, now);
    if (parsed.skip || !parsed.input) return res.status(204).end();

    const result = await ingest(db, settings, parsed.input);

    const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
    res.setHeader("Set-Cookie", [
      `${VISITOR_COOKIE}=${result.visitorId}; Path=/; Max-Age=${VISITOR_COOKIE_MAX_AGE_S}; HttpOnly; SameSite=Lax${secure}`,
      `${SESSION_COOKIE}=${result.sessionId}; Path=/; Max-Age=${settings.sessionInactivityMinutes * 60}; HttpOnly; SameSite=Lax${secure}`,
    ]);
    return res.status(204).end();
  } catch (err) {
    console.error("[analytics] collect failed:", err instanceof Error ? err.message : "unknown error");
    await recordFailure(db, "collect", err instanceof Error ? err.message : "unknown error");
    return res.status(204).end();
  }
}
