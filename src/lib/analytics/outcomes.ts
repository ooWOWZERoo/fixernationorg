// Business outcomes written by the server (Phase 3).
//
// An outcome is a verified result: an account was created, a membership
// started, an application was submitted. It is written from the same code path
// that creates the real record, never from the browser, so it cannot be forged
// by a visitor. Its only job is to link that record to the visit it came from,
// so reports can say which channel or campaign brought it. The numbers on the
// funnel pages that come from records (accounts, memberships, applications)
// are counted from the records themselves.
//
// Rules, in the order they are applied:
//  1. Collection must be on, and the person must not be a test account or staff.
//  2. If the request carries the visitor's browser cookies, the person must have
//     allowed analytics and not be sending a Global Privacy Control signal.
//  3. The event is attached to the visitor's current visit when the cookies
//     name a real one, otherwise to their latest visit (found through the
//     account link made when they signed in).
//  4. If no visit can be found, nothing is stored. Visitors who were never
//     tracked have no visit to attach to, and that is by design.
//  5. The event id is built from the event name and the source record's id, so
//     a repeated Stripe delivery or a retried request is stored once.
//
// recordOutcome never throws. Analytics must not be able to break a signup, a
// payment or an application.

import type { NextApiRequest } from "next";
import { loadConfig, type RawDb } from "./store";
import { EVENTS, cleanProps, type EventName } from "./events";
import { isTestAccountEmail } from "./exclusions";
import { CONSENT_COOKIE, CONSENT_GRANTED, SESSION_COOKIE, VISITOR_COOKIE, isValidId, readCookie } from "./session";

export type OutcomeName = {
  [K in EventName]: (typeof EVENTS)[K]["source"] extends "server" ? K : never;
}[EventName];

export interface OutcomeInput {
  name: OutcomeName;
  /** The id of the record this outcome describes (user, membership, application, RSVP, session id...). Makes the write idempotent. */
  sourceKey: string;
  /** The request that caused it, when a browser made it. Webhooks have none. */
  req?: Pick<NextApiRequest, "headers">;
  userId?: string | null;
  email?: string | null;
  props?: Record<string, unknown>;
  now?: Date;
}

/** A stable id: the same event for the same record always has the same id. */
export function outcomeEventId(name: string, sourceKey: string): string {
  return `srv:${name}:${sourceKey}`.slice(0, 200);
}

function header(req: Pick<NextApiRequest, "headers"> | undefined, name: string): string | undefined {
  const v = req?.headers?.[name];
  return Array.isArray(v) ? v[0] : v;
}

export type OutcomeSkip = "disabled" | "test_account" | "staff" | "consent" | "gpc" | "no_visit" | "invalid" | "error";

export interface OutcomeResult {
  stored: boolean;
  skipped: OutcomeSkip | null;
}

/** What the request itself says about consent. Pure, so the rule can be tested. */
export function requestConsent(req: Pick<NextApiRequest, "headers"> | undefined): "granted" | "declined" | "none" {
  if (!req) return "none";
  if (header(req, "sec-gpc") === "1") return "declined";
  const cookies = header(req, "cookie");
  const consent = readCookie(cookies, CONSENT_COOKIE);
  if (consent === CONSENT_GRANTED) return "granted";
  // A browser that sent cookies but not the consent cookie has not allowed analytics.
  return cookies ? "declined" : "none";
}

export async function recordOutcome(db: RawDb, input: OutcomeInput): Promise<OutcomeResult> {
  try {
    const def = EVENTS[input.name];
    if (!def || def.source !== "server" || !input.sourceKey) return { stored: false, skipped: "invalid" };
    const now = input.now ?? new Date();
    const config = await loadConfig(db);
    if (!config.enabled) return { stored: false, skipped: "disabled" };

    // Who is it? Look the account up so test accounts and staff are never counted.
    let email = input.email ?? null;
    if (input.userId) {
      const u = await db.$queryRaw<{ email: string; adminRole: string }[]>`
        SELECT "email", "adminRole"::text AS "adminRole" FROM "User" WHERE "id" = ${input.userId}`;
      if (u[0]) {
        email = u[0].email;
        if (config.excludeStaff && (u[0].adminRole === "ADMIN" || u[0].adminRole === "SUPER_ADMIN")) return { stored: false, skipped: "staff" };
      }
    }
    if (config.excludeTestAccounts && isTestAccountEmail(email)) return { stored: false, skipped: "test_account" };

    const consent = requestConsent(input.req);
    if (consent === "declined") return { stored: false, skipped: header(input.req, "sec-gpc") === "1" ? "gpc" : "consent" };

    // Find the visit. Cookies first (the browser that caused this), then the account link.
    let sessionId: string | null = null;
    const cookies = header(input.req, "cookie");
    const vid = readCookie(cookies, VISITOR_COOKIE);
    const sid = readCookie(cookies, SESSION_COOKIE);
    if (consent === "granted" && isValidId(vid)) {
      if (isValidId(sid)) {
        const hit = await db.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM "AnalyticsSession" WHERE "id" = ${sid} AND "visitorId" = ${vid}`;
        sessionId = hit[0]?.id ?? null;
      }
      if (!sessionId) {
        const last = await db.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM "AnalyticsSession" WHERE "visitorId" = ${vid} ORDER BY "lastActivityAt" DESC LIMIT 1`;
        sessionId = last[0]?.id ?? null;
      }
      // Link this browser to the account once, so later server-only events (a webhook) can find it.
      if (sessionId && input.userId) {
        await db.$executeRaw`UPDATE "AnalyticsVisitor" SET "userId" = ${input.userId} WHERE "id" = ${vid} AND "userId" IS NULL`;
      }
    }
    if (!sessionId && input.userId) {
      const last = await db.$queryRaw<{ id: string }[]>`
        SELECT s."id" FROM "AnalyticsSession" s JOIN "AnalyticsVisitor" v ON v."id" = s."visitorId"
         WHERE v."userId" = ${input.userId} ORDER BY s."lastActivityAt" DESC LIMIT 1`;
      sessionId = last[0]?.id ?? null;
    }
    if (!sessionId) return { stored: false, skipped: "no_visit" };

    const props = JSON.stringify(cleanProps(input.name, input.props));
    const id = outcomeEventId(input.name, input.sourceKey);
    const inserted = await db.$queryRaw<{ id: string }[]>`
      INSERT INTO "AnalyticsEvent" ("id", "sessionId", "name", "path", "props", "occurredAt")
      VALUES (${id}, ${sessionId}, ${input.name}, NULL, ${props}::jsonb, ${now}::timestamp)
      ON CONFLICT ("id") DO NOTHING RETURNING "id"`;
    return { stored: inserted.length > 0, skipped: null };
  } catch (err) {
    console.error("[analytics/outcome] not recorded:", err instanceof Error ? err.message : "unknown error");
    return { stored: false, skipped: "error" };
  }
}
