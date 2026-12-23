// Session and live-visitor rules. These are the written definitions, in code,
// that the dashboards and the docs both point to. Pure and timestamp based:
// callers pass server time in, so the rules are easy to test.

export const VISITOR_COOKIE = "fn_vid";
export const SESSION_COOKIE = "fn_sid";
export const CONSENT_COOKIE = "fn_consent";

/** The consent cookie value that means "analytics allowed", with a version. */
export const CONSENT_GRANTED = "a1";
export const CONSENT_DECLINED = "a0";

const ID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isValidId(value: unknown): value is string {
  return typeof value === "string" && ID_SHAPE.test(value);
}

/** A session continues while the last activity is inside the inactivity window. */
export function isSessionActive(lastActivityMs: number, nowMs: number, inactivityMinutes: number): boolean {
  return nowMs - lastActivityMs <= inactivityMinutes * 60_000 && nowMs >= lastActivityMs - 5_000;
}

/** A visitor is "currently active" if a heartbeat arrived inside the active window. */
export function isCurrentlyActive(lastSeenMs: number, nowMs: number, activeWindowSeconds: number): boolean {
  return nowMs - lastSeenMs <= activeWindowSeconds * 1000;
}

/**
 * An engaged session lasted at least 10 seconds with the page in view, or
 * viewed two or more pages. Bounce rate is the share of sessions that are not
 * engaged. (Conversion events will also count once Phase 3 adds them.)
 */
export const ENGAGED_MIN_MS = 10_000;
export const ENGAGED_MIN_PAGES = 2;

export function isEngagedSession(engagedMs: number, pageCount: number): boolean {
  return engagedMs >= ENGAGED_MIN_MS || pageCount >= ENGAGED_MIN_PAGES;
}

/** A single page's engagement is capped, so a left-open tab cannot inflate it. */
export const MAX_PAGE_ENGAGEMENT_MS = 30 * 60_000;

export function capEngagement(ms: unknown): number {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return 0;
  return Math.min(MAX_PAGE_ENGAGEMENT_MS, Math.round(ms));
}

/** Parse one cookie out of a Cookie header. */
export function readCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

export const VISITOR_COOKIE_MAX_AGE_S = 395 * 24 * 60 * 60; // 13 months
