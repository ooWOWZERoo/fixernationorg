// Turns one browser request into the values the store needs, and decides
// whether the request is counted at all. Kept separate from the endpoint so
// each rule can be read (and tested) on its own.

import type { NextApiRequest } from "next";
import { createHmac } from "crypto";
import { getToken } from "next-auth/jwt";
import type { AnalyticsConfig } from "./config";
import { browserFamily, deviceCategory, isBotUserAgent, osFamily } from "./device";
import { CLIENT_EVENT_NAMES, clampVitals, cleanProps, isClientEvent, type EventName } from "./events";
import {
  classifyChannel, cleanCampaign, cleanGeo, contentSlug, isInternalHost, normalizePath,
  primaryLanguage, referrerHost, screenBucket,
} from "./sanitize";
import { CONSENT_COOKIE, CONSENT_GRANTED, SESSION_COOKIE, VISITOR_COOKIE, isValidId, readCookie } from "./session";
import { isTestAccountEmail, rateLimited } from "./exclusions";
import { clientIpFromHeaders, cleanCity, isExcludedIp } from "./ip";
import type { AuthState, CleanEvent, IngestInput } from "./store";

const MEMBER_ROLES = new Set(["MEMBER", "PROVIDER", "AMBASSADOR"]);
const STAFF = new Set(["ADMIN", "SUPER_ADMIN"]);
const MAX_EVENTS = 20;

export type Skip =
  | "consent"
  | "gpc"
  | "origin"
  | "disabled"
  | "bot"
  | "staff"
  | "test_account"
  | "internal_ip"
  | "rate"
  | "empty";

function clientKey(req: NextApiRequest): string {
  const fwd = req.headers["x-forwarded-for"];
  const ip = (typeof fwd === "string" ? fwd.split(",")[0].trim() : req.socket?.remoteAddress) ?? "unknown";
  return createHmac("sha256", process.env.AUTH_SECRET ?? "analytics").update(ip).digest("hex").slice(0, 16);
}

function header(req: NextApiRequest, name: string): string | undefined {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
}

export interface Parsed {
  skip: Skip | null;
  input?: IngestInput;
}

/** Everything the endpoint needs before touching the database (except settings). */
export async function parseRequest(req: NextApiRequest, config: AnalyticsConfig, now: Date): Promise<Parsed> {
  if (!config.enabled) return { skip: "disabled" };
  if (header(req, "sec-gpc") === "1") return { skip: "gpc" };
  if (readCookie(header(req, "cookie"), CONSENT_COOKIE) !== CONSENT_GRANTED) return { skip: "consent" };

  const origin = header(req, "origin");
  const host = header(req, "host");
  if (origin) {
    try {
      if (new URL(origin).host !== host) return { skip: "origin" };
    } catch {
      return { skip: "origin" };
    }
  }

  const ua = header(req, "user-agent") ?? "";
  if (config.botFiltering && isBotUserAgent(ua)) return { skip: "bot" };
  // The address is compared with the exclusion list in memory. It is kept only
  // when "Record IP address and city" is on (see ctx below).
  const clientIp = clientIpFromHeaders(req.headers, req.socket?.remoteAddress);
  if (isExcludedIp(clientIp, config.excludedIpAddresses)) return { skip: "internal_ip" };
  if (rateLimited(clientKey(req), now.getTime())) return { skip: "rate" };

  // Who is this? Read from the signed session token. No database call.
  let userId: string | null = null;
  let authState: AuthState = "guest";
  const token = await getToken({ req, secret: process.env.AUTH_SECRET }).catch(() => null);
  if (token?.sub) {
    userId = token.sub;
    const role = typeof token.role === "string" ? token.role : "";
    const adminRole = typeof token.adminRole === "string" ? token.adminRole : "";
    if (config.excludeStaff && (STAFF.has(adminRole) || STAFF.has(role))) return { skip: "staff" };
    if (config.excludeTestAccounts && isTestAccountEmail(token.email)) return { skip: "test_account" };
    authState = MEMBER_ROLES.has(role) || STAFF.has(adminRole) ? "member" : "signed_in";
  }

  const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
  const path = normalizePath(body.path);

  const events: CleanEvent[] = [];
  const raw = Array.isArray(body.events) ? body.events.slice(0, MAX_EVENTS) : [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const e = item as Record<string, unknown>;
    if (!isValidId(e.id) || !isClientEvent(e.name)) continue;
    const name = e.name as EventName;
    // The not-found page never reports the address that was attempted.
    const evPath = name === "page_not_found" ? "/404" : normalizePath(e.path ?? body.path);
    if (!evPath) continue;
    let props = cleanProps(name, e.props);
    if (name === "web_vitals") {
      props = clampVitals(props);
      if (Object.keys(props).length === 0) continue;
    }
    // A content slug is kept only for approved public content (never issue topics).
    if ("content" in props) {
      const slug = contentSlug(evPath, props.content);
      if (slug) props.content = slug;
      else delete props.content;
    }
    events.push({ id: e.id, name, path: evPath, props });
  }

  const heartbeat = body.heartbeat === true && path !== null;
  if (!heartbeat && events.length === 0) return { skip: "empty" };

  // Where the visit came from. Only read when a new session starts.
  const ctxIn = (body.ctx && typeof body.ctx === "object" ? body.ctx : {}) as Record<string, unknown>;
  let refHost = referrerHost(ctxIn.referrer);
  if (isInternalHost(refHost, host ?? null)) refHost = null;
  const campaign = cleanCampaign({ ...(typeof ctxIn.utm === "object" && ctxIn.utm ? ctxIn.utm : {}), ref: ctxIn.ref, promo: ctxIn.promo });
  const geo = cleanGeo(header(req, "x-vercel-ip-country"), header(req, "x-vercel-ip-country-region"));
  const vw = events.find((e) => typeof e.props.vw === "number")?.props.vw;

  return {
    skip: null,
    input: {
      ctx: {
        now,
        visitorCookie: ((c) => (isValidId(c) ? c : null))(readCookie(header(req, "cookie"), VISITOR_COOKIE)),
        sessionCookie: ((c) => (isValidId(c) ? c : null))(readCookie(header(req, "cookie"), SESSION_COOKIE)),
        userId,
        authState,
        deviceCategory: deviceCategory(ua),
        browser: browserFamily(ua),
        os: osFamily(ua),
        language: primaryLanguage(header(req, "accept-language")),
        screenSize: screenBucket(typeof body.vw === "number" ? body.vw : vw),
        country: geo.country,
        region: geo.region,
        ip: config.collectIpAddress ? clientIp : null,
        city: config.collectIpAddress ? cleanCity(header(req, "x-vercel-ip-city")) : null,
        referrerHost: refHost,
        campaign,
        channel: classifyChannel(campaign, refHost),
      },
      path,
      heartbeat,
      events,
    },
  };
}

export { CLIENT_EVENT_NAMES };
