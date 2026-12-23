// Browser-side consent. The choice is stored in a small first-party cookie so
// the server can enforce it too (the collection endpoint refuses requests that
// do not carry it). Nothing is collected until the visitor allows it.

import { CONSENT_COOKIE, CONSENT_DECLINED, CONSENT_GRANTED } from "./session";

export type ConsentState = "granted" | "declined" | null;

export const CONSENT_EVENT = "fn-consent-change";
export const OPEN_PREFERENCES_EVENT = "fn-consent-open";
const MAX_AGE_S = 180 * 24 * 60 * 60; // ask again after about six months

function readCookie(name: string): string | null {
  if (typeof document === "undefined") return null;
  for (const part of document.cookie.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

/** True when the browser sends a Global Privacy Control signal. Treated as "no". */
export function privacySignalOn(): boolean {
  if (typeof navigator === "undefined") return false;
  return (navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl === true;
}

export function getConsent(): ConsentState {
  if (privacySignalOn()) return "declined";
  const v = readCookie(CONSENT_COOKIE);
  if (v === CONSENT_GRANTED) return "granted";
  if (v === CONSENT_DECLINED) return "declined";
  return null;
}

export function setConsent(choice: "granted" | "declined"): void {
  if (typeof document === "undefined") return;
  const secure = location.protocol === "https:" ? "; Secure" : "";
  const value = choice === "granted" ? CONSENT_GRANTED : CONSENT_DECLINED;
  document.cookie = `${CONSENT_COOKIE}=${value}; Path=/; Max-Age=${MAX_AGE_S}; SameSite=Lax${secure}`;
  window.dispatchEvent(new CustomEvent(CONSENT_EVENT, { detail: choice }));
}

export function openPreferences(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(OPEN_PREFERENCES_EVENT));
}

// What the public config endpoint says, fetched once per page load and kept
// for five minutes so single-page navigation never refetches it.
export interface PublicConfig {
  enabled: boolean;
  heartbeatSeconds: number;
}

let pending: Promise<PublicConfig> | null = null;

export function getPublicConfig(): Promise<PublicConfig> {
  if (pending) return pending;
  pending = (async () => {
    try {
      const cached = sessionStorage.getItem("fn_an_cfg");
      if (cached) {
        const { at, cfg } = JSON.parse(cached) as { at: number; cfg: PublicConfig };
        if (Date.now() - at < 5 * 60_000) return cfg;
      }
    } catch {
      /* storage can be blocked; fall through */
    }
    try {
      const r = await fetch("/api/public/analytics-config", { credentials: "omit" });
      const cfg = (r.ok ? await r.json() : { enabled: false, heartbeatSeconds: 0 }) as PublicConfig;
      try {
        sessionStorage.setItem("fn_an_cfg", JSON.stringify({ at: Date.now(), cfg }));
      } catch {
        /* ignore */
      }
      return cfg;
    } catch {
      return { enabled: false, heartbeatSeconds: 0 };
    }
  })();
  return pending;
}
