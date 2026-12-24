// Database access for Fixer Nation Insights. Written as plain parameterized SQL
// (tagged templates, never string building) because every write here is a small
// upsert that needs to be one round trip. The caller passes the database in, so
// the same code runs against the real client and against a scratch database in
// tests.
//
// Hard rules kept in this file:
//  - Time always comes from the server (`now`), never from the browser.
//  - No user agent string, full URL or query string is ever written. An IP address
//    and city are written only when a Super Admin has turned on "Record IP address
//    and city", only for a visitor who allowed analytics, and only on the visit
//    record. They are erased after `ipRetentionDays` (see purgeExpired).
//  - Nothing here touches a transactional table except the optional
//    AnalyticsVisitor.userId link.

import type { PrismaClient } from "@prisma/client";
import { randomUUID } from "crypto";
import { SETTING_PREFIX, parseConfig, rowsToValues, staleAfterMinutes, type AnalyticsConfig } from "./config";
import type { EventName } from "./events";
import type { Campaign, Channel } from "./sanitize";
import { purgeOldSummaries } from "./rollup";

export type RawDb = Pick<PrismaClient, "$queryRaw" | "$executeRaw">;
export type AuthState = "guest" | "signed_in" | "member";

// ── Settings ────────────────────────────────────────────────────────────────

let cached: { at: number; config: AnalyticsConfig } | null = null;
const CONFIG_TTL_MS = 30_000;

export function clearConfigCache(): void {
  cached = null;
}

/** Current settings. Cached for 30 seconds per server instance. */
export async function loadConfig(db: RawDb, now: number = Date.now()): Promise<AnalyticsConfig> {
  if (cached && now - cached.at < CONFIG_TTL_MS) return cached.config;
  const rows = await db.$queryRaw<{ key: string; value: string }[]>`
    SELECT "key", "value" FROM "Setting" WHERE "key" LIKE 'analytics.%'`;
  const config = parseConfig(rowsToValues(rows));
  cached = { at: now, config };
  return config;
}

/** Write settings (already validated by the caller) and drop the cache. */
export async function saveConfig(db: RawDb, values: Record<string, string>, now: Date = new Date()): Promise<void> {
  for (const [k, v] of Object.entries(values)) {
    await db.$executeRaw`
      INSERT INTO "Setting" ("key", "value", "updatedAt")
      VALUES (${SETTING_PREFIX + k}, ${v}, ${now}::timestamp)
      ON CONFLICT ("key") DO UPDATE SET "value" = EXCLUDED."value", "updatedAt" = EXCLUDED."updatedAt"`;
  }
  clearConfigCache();
}

// ── Ingest ──────────────────────────────────────────────────────────────────

export interface RequestContext {
  now: Date;
  visitorCookie: string | null;
  sessionCookie: string | null;
  userId: string | null;
  authState: AuthState;
  deviceCategory: string | null;
  browser: string | null;
  os: string | null;
  language: string | null;
  screenSize: string | null;
  country: string | null;
  region: string | null;
  /** Null unless "Record IP address and city" is on. */
  ip: string | null;
  city: string | null;
  /** Only used when a new session starts. */
  referrerHost: string | null;
  campaign: Campaign;
  channel: Channel;
}

export interface CleanEvent {
  id: string;
  name: EventName;
  path: string | null;
  props: Record<string, string | number | boolean>;
}

export interface IngestInput {
  ctx: RequestContext;
  /** The page the visitor is on, already normalized. */
  path: string | null;
  heartbeat: boolean;
  events: CleanEvent[];
}

export interface IngestResult {
  visitorId: string;
  sessionId: string;
  newSession: boolean;
  newVisitor: boolean;
  stored: number;
}

/** Events that show a person is at the page, as opposed to leaving or erroring. */
const PRESENCE_EVENTS: EventName[] = ["page_view", "scroll_depth", "cta_click", "outbound_click", "file_download"];

function minuteOf(d: Date): Date {
  return new Date(Math.floor(d.getTime() / 60_000) * 60_000);
}

export async function ingest(db: RawDb, config: AnalyticsConfig, input: IngestInput): Promise<IngestResult> {
  const { ctx, path } = input;
  const now = ctx.now;
  const cutoff = new Date(now.getTime() - config.sessionInactivityMinutes * 60_000);

  const visitorId = ctx.visitorCookie ?? randomUUID();
  let sessionId = ctx.sessionCookie;
  let newSession = false;
  let newVisitor = false;

  // 1. Continue the session if it is still inside the inactivity window and
  //    belongs to this visitor. This single UPDATE is also the "touch".
  let alive = false;
  if (sessionId) {
    const touched = await db.$queryRaw<{ id: string }[]>`
      UPDATE "AnalyticsSession"
         SET "lastActivityAt" = ${now}::timestamp, "authState" = ${ctx.authState}
       WHERE "id" = ${sessionId} AND "visitorId" = ${visitorId} AND "lastActivityAt" >= ${cutoff}::timestamp
      RETURNING "id"`;
    alive = touched.length > 0;
  }

  // 2. Otherwise start a new one, creating the visitor row on first sight.
  if (!alive) {
    sessionId = randomUUID();
    newSession = true;
    const c = ctx.campaign;
    const landing = path ?? input.events.find((e) => e.path)?.path ?? null;
    const visitor = await db.$queryRaw<{ inserted: boolean }[]>`
      INSERT INTO "AnalyticsVisitor"
        ("id", "firstSeenAt", "lastSeenAt", "userId", "firstChannel", "firstSource", "firstMedium", "firstCampaign",
         "firstContent", "firstTerm", "firstRefCode", "firstPromoCode", "firstReferrerHost", "firstLandingPath",
         "country", "region", "deviceCategory")
      VALUES
        (${visitorId}, ${now}::timestamp, ${now}::timestamp, ${ctx.userId}, ${ctx.channel}, ${c.source}, ${c.medium},
         ${c.campaign}, ${c.content}, ${c.term}, ${c.refCode}, ${c.promoCode}, ${ctx.referrerHost}, ${landing},
         ${ctx.country}, ${ctx.region}, ${ctx.deviceCategory})
      ON CONFLICT ("id") DO UPDATE
         SET "lastSeenAt" = EXCLUDED."lastSeenAt",
             "userId" = COALESCE(EXCLUDED."userId", "AnalyticsVisitor"."userId")
      RETURNING (xmax = 0) AS "inserted"`;
    newVisitor = visitor[0]?.inserted === true;
    await db.$executeRaw`
      INSERT INTO "AnalyticsSession"
        ("id", "visitorId", "startedAt", "lastActivityAt", "landingPath", "exitPath", "pageCount", "engagedMs",
         "channel", "source", "medium", "campaign", "content", "term", "refCode", "promoCode", "referrerHost",
         "country", "region", "deviceCategory", "browser", "os", "language", "screenSize", "authState", "isNewVisitor",
         "ipAddress", "city")
      VALUES
        (${sessionId}, ${visitorId}, ${now}::timestamp, ${now}::timestamp, ${landing}, ${landing}, 0, 0,
         ${ctx.channel}, ${c.source}, ${c.medium}, ${c.campaign}, ${c.content}, ${c.term}, ${c.refCode}, ${c.promoCode},
         ${ctx.referrerHost}, ${ctx.country}, ${ctx.region}, ${ctx.deviceCategory}, ${ctx.browser}, ${ctx.os},
         ${ctx.language}, ${ctx.screenSize}, ${ctx.authState}, ${newVisitor}, ${ctx.ip ?? null}, ${ctx.city ?? null})`;
  } else if (ctx.userId) {
    // A returning session where the visitor has since signed in: link once.
    await db.$executeRaw`
      UPDATE "AnalyticsVisitor" SET "userId" = ${ctx.userId}
       WHERE "id" = ${visitorId} AND "userId" IS DISTINCT FROM ${ctx.userId}`;
  }
  const sid = sessionId as string;

  // 3. Store events. The client's id is the primary key, so a resent batch
  //    cannot be counted twice. Only newly inserted rows move the counters.
  let stored = 0;
  if (input.events.length > 0) {
    const ids = input.events.map((e) => e.id);
    const names = input.events.map((e) => e.name as string);
    const paths = input.events.map((e) => e.path);
    const props = input.events.map((e) => JSON.stringify(e.props));
    const inserted = await db.$queryRaw<{ id: string; name: string }[]>`
      INSERT INTO "AnalyticsEvent" ("id", "sessionId", "name", "path", "props", "occurredAt")
      SELECT t."id", ${sid}, t."name", t."path", t."props"::jsonb, ${now}::timestamp + (t."ord" * interval '1 millisecond')
        FROM unnest(${ids}::text[], ${names}::text[], ${paths}::text[], ${props}::text[]) WITH ORDINALITY AS t("id", "name", "path", "props", "ord")
      ON CONFLICT ("id") DO NOTHING
      RETURNING "id", "name"`;
    stored = inserted.length;
    const fresh = new Set(inserted.map((r) => r.id));
    let pages = 0;
    let engaged = 0;
    let lastPage: string | null = null;
    for (const e of input.events) {
      if (!fresh.has(e.id)) continue;
      if (e.name === "page_view") {
        pages += 1;
        if (e.path) lastPage = e.path;
      } else if (e.name === "page_engagement" && typeof e.props.ms === "number") {
        engaged += e.props.ms;
      }
    }
    if (pages > 0 || engaged > 0) {
      await db.$executeRaw`
        UPDATE "AnalyticsSession"
           SET "pageCount" = "pageCount" + ${pages},
               "engagedMs" = "engagedMs" + ${Math.min(engaged, 2_147_483_000)},
               "exitPath" = COALESCE(${lastPage}::text, "exitPath")
         WHERE "id" = ${sid}`;
    }
  }

  // 4. Presence: one overwritten row per session, plus one row per active minute.
  const showsPresence = input.heartbeat || input.events.some((e) => PRESENCE_EVENTS.includes(e.name));
  if (showsPresence) {
    const minute = minuteOf(now);
    await db.$executeRaw`
      WITH p AS (
        INSERT INTO "AnalyticsPresence" ("sessionId", "lastSeenAt", "path", "authState", "deviceCategory", "region", "channel")
        SELECT s."id", ${now}::timestamp, ${path}::text, ${ctx.authState}::text, s."deviceCategory", s."region", s."channel"
          FROM "AnalyticsSession" s WHERE s."id" = ${sid}
        ON CONFLICT ("sessionId") DO UPDATE
           SET "lastSeenAt" = EXCLUDED."lastSeenAt", "path" = EXCLUDED."path", "authState" = EXCLUDED."authState"
        RETURNING "sessionId"
      )
      INSERT INTO "AnalyticsPresenceMinute" ("minute", "sessionId")
      SELECT ${minute}::timestamp, p."sessionId" FROM p
      ON CONFLICT DO NOTHING`;
  }

  return { visitorId, sessionId: sid, newSession, newVisitor, stored };
}

export async function recordFailure(db: RawDb, kind: string, message: string, now: Date = new Date()): Promise<void> {
  try {
    await db.$executeRaw`
      INSERT INTO "AnalyticsIngestFailure" ("id", "occurredAt", "kind", "message")
      VALUES (${randomUUID()}, ${now}::timestamp, ${kind.slice(0, 40)}, ${message.slice(0, 500)})`;
  } catch {
    /* A failure to record a failure must never surface. */
  }
}

// ── Live reporting ──────────────────────────────────────────────────────────

export interface LiveBreakdownRow {
  label: string;
  count: number;
}

export interface LiveSummary {
  generatedAt: string;
  windowSeconds: number;
  active: number;
  guests: number;
  signedIn: number;
  members: number;
  newSessionsLast5Min: number;
  byPage: LiveBreakdownRow[];
  bySource: LiveBreakdownRow[];
  byDevice: LiveBreakdownRow[];
  byRegion: LiveBreakdownRow[];
  /** Regions grouped into "Other" because they were under the minimum cell size. */
  regionGrouped: boolean;
  /** One point per minute for the last 30 minutes, oldest first. */
  trend: { minute: string; count: number }[];
}

/** Group counts under `min` into a single "Other" row, so tiny cells are not shown on their own. */
export function groupSmallCells(rows: LiveBreakdownRow[], min: number): { rows: LiveBreakdownRow[]; grouped: boolean } {
  const big = rows.filter((r) => r.count >= min);
  const smallTotal = rows.filter((r) => r.count < min).reduce((n, r) => n + r.count, 0);
  const grouped = rows.length !== big.length;
  if (smallTotal > 0) big.push({ label: "Other", count: smallTotal });
  return { rows: big, grouped };
}

export async function liveSummary(db: RawDb, config: AnalyticsConfig, now: Date = new Date()): Promise<LiveSummary> {
  const since = new Date(now.getTime() - config.activeWindowSeconds * 1000);
  const fiveMin = new Date(now.getTime() - 5 * 60_000);
  const trendEnd = minuteOf(now);
  const trendStart = new Date(trendEnd.getTime() - 29 * 60_000);

  const group = (rows: { label: string | null; n: number }[]): LiveBreakdownRow[] =>
    rows.map((r) => ({ label: r.label ?? "Unknown", count: Number(r.n) }));

  const [byAuth, newSessions, byPage, bySource, byDevice, byRegion, trend] = await Promise.all([
    db.$queryRaw<{ label: string; n: number }[]>`
      SELECT "authState" AS label, count(*)::int AS n FROM "AnalyticsPresence"
       WHERE "lastSeenAt" > ${since}::timestamp GROUP BY 1`,
    db.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM "AnalyticsSession" WHERE "startedAt" > ${fiveMin}::timestamp`,
    db.$queryRaw<{ label: string | null; n: number }[]>`
      SELECT "path" AS label, count(*)::int AS n FROM "AnalyticsPresence"
       WHERE "lastSeenAt" > ${since}::timestamp GROUP BY 1 ORDER BY n DESC, label LIMIT 10`,
    db.$queryRaw<{ label: string | null; n: number }[]>`
      SELECT "channel" AS label, count(*)::int AS n FROM "AnalyticsPresence"
       WHERE "lastSeenAt" > ${since}::timestamp GROUP BY 1 ORDER BY n DESC, label LIMIT 10`,
    db.$queryRaw<{ label: string | null; n: number }[]>`
      SELECT "deviceCategory" AS label, count(*)::int AS n FROM "AnalyticsPresence"
       WHERE "lastSeenAt" > ${since}::timestamp GROUP BY 1 ORDER BY n DESC, label LIMIT 10`,
    db.$queryRaw<{ label: string | null; n: number }[]>`
      SELECT "region" AS label, count(*)::int AS n FROM "AnalyticsPresence"
       WHERE "lastSeenAt" > ${since}::timestamp GROUP BY 1 ORDER BY n DESC, label LIMIT 25`,
    // A point counts the sessions active in that minute or the one before,
    // which approximates the 90 second "currently active" window.
    db.$queryRaw<{ minute: Date; n: number }[]>`
      SELECT g.m AS minute,
             (SELECT count(DISTINCT p."sessionId")::int FROM "AnalyticsPresenceMinute" p
               WHERE p."minute" > g.m - interval '2 minutes' AND p."minute" <= g.m) AS n
        FROM generate_series(${trendStart}::timestamp, ${trendEnd}::timestamp, interval '1 minute') AS g(m)
       ORDER BY g.m`,
  ]);

  const count = (label: string) => Number(byAuth.find((r) => r.label === label)?.n ?? 0);
  const guests = count("guest");
  const signedIn = count("signed_in");
  const members = count("member");
  const regions = groupSmallCells(group(byRegion), config.minCellSize);

  return {
    generatedAt: now.toISOString(),
    windowSeconds: config.activeWindowSeconds,
    active: guests + signedIn + members,
    guests,
    signedIn,
    members,
    newSessionsLast5Min: Number(newSessions[0]?.n ?? 0),
    byPage: group(byPage),
    bySource: group(bySource),
    byDevice: group(byDevice),
    byRegion: regions.rows,
    regionGrouped: regions.grouped,
    trend: trend.map((t) => ({ minute: new Date(t.minute).toISOString(), count: Number(t.n) })),
  };
}

/** Just the headline numbers, for the small dashboard tile. */
export async function liveCount(
  db: RawDb,
  config: AnalyticsConfig,
  now: Date = new Date(),
): Promise<{ active: number; guests: number; signedIn: number; members: number }> {
  const since = new Date(now.getTime() - config.activeWindowSeconds * 1000);
  const rows = await db.$queryRaw<{ label: string; n: number }[]>`
    SELECT "authState" AS label, count(*)::int AS n FROM "AnalyticsPresence"
     WHERE "lastSeenAt" > ${since}::timestamp GROUP BY 1`;
  const get = (l: string) => Number(rows.find((r) => r.label === l)?.n ?? 0);
  const guests = get("guest");
  const signedIn = get("signed_in");
  const members = get("member");
  return { active: guests + signedIn + members, guests, signedIn, members };
}

// ── Health ──────────────────────────────────────────────────────────────────

export type HealthLevel = "ok" | "watch" | "problem" | "off";

export interface HealthReport {
  collectionEnabled: boolean;
  lastEventAt: string | null;
  lastHeartbeatAt: string | null;
  staleAfterMinutes: number;
  freshness: HealthLevel;
  failuresLast24h: number;
  lastFailure: { at: string; kind: string; message: string } | null;
  maintenance: { status: string; lastRunAt: string | null; error: string | null } | null;
  counts: { sessionsToday: number; eventsStored: number; activeNow: number };
}

export function freshnessLevel(
  enabled: boolean,
  lastEventAt: Date | null,
  now: Date,
  staleMinutes: number,
): HealthLevel {
  if (!enabled) return "off";
  if (!lastEventAt) return "watch";
  const ageMin = (now.getTime() - lastEventAt.getTime()) / 60_000;
  return ageMin > staleMinutes ? "watch" : "ok";
}

export async function health(db: RawDb, config: AnalyticsConfig, now: Date = new Date()): Promise<HealthReport> {
  const dayAgo = new Date(now.getTime() - 24 * 3600_000);
  const dayStart = new Date(now.getTime() - 24 * 3600_000);
  const activeSince = new Date(now.getTime() - config.activeWindowSeconds * 1000);
  const [lastEvent, lastBeat, failures, lastFail, cron, sessions, events, active] = await Promise.all([
    db.$queryRaw<{ t: Date | null }[]>`SELECT max("occurredAt") AS t FROM "AnalyticsEvent"`,
    db.$queryRaw<{ t: Date | null }[]>`SELECT max("lastSeenAt") AS t FROM "AnalyticsPresence"`,
    db.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "AnalyticsIngestFailure" WHERE "occurredAt" > ${dayAgo}::timestamp`,
    db.$queryRaw<{ occurredAt: Date; kind: string; message: string }[]>`
      SELECT "occurredAt", "kind", "message" FROM "AnalyticsIngestFailure" ORDER BY "occurredAt" DESC LIMIT 1`,
    db.$queryRaw<{ status: string; lastRunAt: Date | null; errorMessage: string | null }[]>`
      SELECT "status"::text AS status, "lastRunAt", "errorMessage" FROM "CronJob" WHERE "key" = 'analytics-maintenance'`,
    db.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "AnalyticsSession" WHERE "startedAt" > ${dayStart}::timestamp`,
    db.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "AnalyticsEvent"`,
    db.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "AnalyticsPresence" WHERE "lastSeenAt" > ${activeSince}::timestamp`,
  ]);
  const stale = staleAfterMinutes(config.expectedDailyVisitors);
  const lastEventAt = lastEvent[0]?.t ? new Date(lastEvent[0].t) : null;
  const lastHeartbeatAt = lastBeat[0]?.t ? new Date(lastBeat[0].t) : null;
  const failureCount = Number(failures[0]?.n ?? 0);
  let freshness = freshnessLevel(config.enabled, lastEventAt, now, stale);
  if (config.enabled && failureCount > 0 && freshness === "ok") freshness = "watch";
  return {
    collectionEnabled: config.enabled,
    lastEventAt: lastEventAt?.toISOString() ?? null,
    lastHeartbeatAt: lastHeartbeatAt?.toISOString() ?? null,
    staleAfterMinutes: stale,
    freshness,
    failuresLast24h: failureCount,
    lastFailure: lastFail[0]
      ? { at: new Date(lastFail[0].occurredAt).toISOString(), kind: lastFail[0].kind, message: lastFail[0].message }
      : null,
    maintenance: cron[0]
      ? { status: cron[0].status, lastRunAt: cron[0].lastRunAt ? new Date(cron[0].lastRunAt).toISOString() : null, error: cron[0].errorMessage }
      : null,
    counts: { sessionsToday: Number(sessions[0]?.n ?? 0), eventsStored: Number(events[0]?.n ?? 0), activeNow: Number(active[0]?.n ?? 0) },
  };
}

// ── Maintenance ─────────────────────────────────────────────────────────────

export interface PurgeResult {
  presence: number;
  presenceMinutes: number;
  events: number;
  sessions: number;
  visitors: number;
  failures: number;
  summaries: number;
  /** Visit records whose stored IP address and city were erased. */
  ips: number;
  timedOut: boolean;
}

const BATCH = 5000;

/**
 * Delete expired rows in small batches, oldest first, stopping at the time
 * budget. Order matters: events (shortest retention) before sessions, sessions
 * before the visitors they belong to.
 */
export async function purgeExpired(
  db: RawDb,
  config: AnalyticsConfig,
  now: Date = new Date(),
  budgetMs = 20_000,
): Promise<PurgeResult> {
  const started = Date.now();
  const out: PurgeResult = { presence: 0, presenceMinutes: 0, events: 0, sessions: 0, visitors: 0, failures: 0, summaries: 0, ips: 0, timedOut: false };
  const day = 24 * 3600_000;
  const cuts = {
    presence: new Date(now.getTime() - day),
    minutes: new Date(now.getTime() - 3 * 3600_000),
    events: new Date(now.getTime() - config.eventRetentionDays * day),
    sessions: new Date(now.getTime() - config.sessionRetentionDays * day),
    failures: new Date(now.getTime() - 30 * day),
    ips: new Date(now.getTime() - config.ipRetentionDays * day),
  };

  const loop = async (run: () => Promise<number>): Promise<number> => {
    let total = 0;
    for (;;) {
      if (Date.now() - started > budgetMs) {
        out.timedOut = true;
        return total;
      }
      const n = Number(await run());
      total += n;
      if (n < BATCH) return total;
    }
  };

  // Erase stored IP addresses and cities first; the visit record stays.
  out.ips = await loop(
    () => db.$executeRaw`UPDATE "AnalyticsSession" SET "ipAddress" = NULL, "city" = NULL WHERE "id" IN (
      SELECT "id" FROM "AnalyticsSession"
       WHERE "startedAt" < ${cuts.ips}::timestamp AND ("ipAddress" IS NOT NULL OR "city" IS NOT NULL) LIMIT ${BATCH})`,
  );
  out.presence = await loop(
    () => db.$executeRaw`DELETE FROM "AnalyticsPresence" WHERE "sessionId" IN (
      SELECT "sessionId" FROM "AnalyticsPresence" WHERE "lastSeenAt" < ${cuts.presence}::timestamp LIMIT ${BATCH})`,
  );
  out.presenceMinutes = await loop(
    () => db.$executeRaw`DELETE FROM "AnalyticsPresenceMinute" WHERE ("minute", "sessionId") IN (
      SELECT "minute", "sessionId" FROM "AnalyticsPresenceMinute" WHERE "minute" < ${cuts.minutes}::timestamp LIMIT ${BATCH})`,
  );
  out.events = await loop(
    () => db.$executeRaw`DELETE FROM "AnalyticsEvent" WHERE "id" IN (
      SELECT "id" FROM "AnalyticsEvent" WHERE "occurredAt" < ${cuts.events}::timestamp LIMIT ${BATCH})`,
  );
  out.sessions = await loop(
    () => db.$executeRaw`DELETE FROM "AnalyticsSession" WHERE "id" IN (
      SELECT "id" FROM "AnalyticsSession" WHERE "lastActivityAt" < ${cuts.sessions}::timestamp LIMIT ${BATCH})`,
  );
  out.visitors = await loop(
    () => db.$executeRaw`DELETE FROM "AnalyticsVisitor" WHERE "id" IN (
      SELECT v."id" FROM "AnalyticsVisitor" v
       WHERE v."lastSeenAt" < ${cuts.sessions}::timestamp
         AND NOT EXISTS (SELECT 1 FROM "AnalyticsSession" s WHERE s."visitorId" = v."id") LIMIT ${BATCH})`,
  );
  out.failures = await loop(
    () => db.$executeRaw`DELETE FROM "AnalyticsIngestFailure" WHERE "id" IN (
      SELECT "id" FROM "AnalyticsIngestFailure" WHERE "occurredAt" < ${cuts.failures}::timestamp LIMIT ${BATCH})`,
  );
  out.summaries = await purgeOldSummaries(db, now);
  return out;
}

// ── Recent visits (Super Admin only) ────────────────────────────────────────

export interface RecentVisit {
  startedAt: string;
  ipAddress: string | null;
  city: string | null;
  region: string | null;
  country: string | null;
  landingPath: string | null;
  channel: string | null;
  deviceCategory: string | null;
  browser: string | null;
  authState: string;
  pageCount: number;
}

/** The newest visits, with the IP address and city where one was recorded. */
export async function recentVisits(db: RawDb, limit = 100): Promise<RecentVisit[]> {
  const n = Math.min(200, Math.max(1, Math.floor(limit)));
  const rows = await db.$queryRaw<(Omit<RecentVisit, "startedAt"> & { startedAt: Date })[]>`
    SELECT "startedAt", "ipAddress", "city", "region", "country", "landingPath", "channel",
           "deviceCategory", "browser", "authState", "pageCount"
      FROM "AnalyticsSession"
     ORDER BY "startedAt" DESC
     LIMIT ${n}`;
  return rows.map((r) => ({ ...r, startedAt: new Date(r.startedAt).toISOString() }));
}
