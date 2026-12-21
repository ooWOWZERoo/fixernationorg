"use strict";

// Preserve the original path, query and fragment, without allowing an
// authentication redirect to leave the current deployment.
function signInDestination(callbackUrl, legacyFrom, origin) {
  const candidate = typeof callbackUrl === "string" ? callbackUrl
    : typeof legacyFrom === "string" ? legacyFrom
    : "/";
  try {
    if (candidate.includes("\\") || /[\u0000-\u001f\u007f]/.test(candidate)) return "/";
    const base = new URL(origin);
    const target = new URL(candidate, base);
    if (target.origin !== base.origin || !["https:", "http:"].includes(target.protocol) ||
        target.username || target.password || target.pathname.startsWith("//") ||
        /^\/(?:%2f|%5c)/i.test(target.pathname)) return "/";
    return target.pathname + target.search + target.hash;
  } catch {
    return "/";
  }
}
module.exports = { signInDestination };
