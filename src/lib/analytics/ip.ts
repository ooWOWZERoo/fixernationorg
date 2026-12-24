// Request-time IP address helpers for Fixer Nation Insights. Pure. The address
// cleaning itself (normalizeIp, cleanIpList) lives in config.ts so the settings
// parser stays import-free; it is re-exported here for callers.
//
// An address is only ever stored for a visitor who chose "Allow analytics",
// and only while the Super Admin switch "Record IP address and city" is on.
// The exclusion list is different: incoming addresses are compared with it in
// memory and never written anywhere.

import { normalizeIp, cleanIpList, MAX_EXCLUDED_IPS } from "./config";

export { normalizeIp, cleanIpList, MAX_EXCLUDED_IPS };

/** The address a request came from, as the host reports it. First entry of x-forwarded-for wins. */
export function clientIpFromHeaders(
  headers: Record<string, string | string[] | undefined>,
  socketAddress?: string | null,
): string | null {
  const pick = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const forwarded = pick(headers["x-forwarded-for"]);
  const candidates = [forwarded ? forwarded.split(",")[0] : undefined, pick(headers["x-real-ip"]), socketAddress ?? undefined];
  for (const c of candidates) {
    const ip = normalizeIp(c);
    if (ip) return ip;
  }
  return null;
}

export function isExcludedIp(ip: string | null, list: string): boolean {
  if (!ip || !list) return false;
  return list.split(",").includes(ip);
}

/** City name from the host's geo header (it arrives URL-encoded). Short, printable text only. */
export function cleanCity(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 200) return null;
  let s = raw;
  try {
    s = decodeURIComponent(raw);
  } catch {
    /* use as sent */
  }
  s = s.replace(/[\u0000-\u001f\u007f<>]/g, "").trim();
  return s.length > 0 && s.length <= 60 ? s : null;
}
