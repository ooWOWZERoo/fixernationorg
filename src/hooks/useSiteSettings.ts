import { useEffect, useState } from "react";

interface SiteSettings {
  logoUrl?: unknown;
  marketLink?: unknown;
}

let pending: Promise<SiteSettings | null> | null = null;

/** The public site settings. Parts of the page that ask at the same moment share one request. */
export function fetchSiteSettings(): Promise<SiteSettings | null> {
  pending ??= fetch("/api/public/site-settings")
    .then((r) => (r.ok ? (r.json() as Promise<SiteSettings>) : null))
    .finally(() => { pending = null; });
  return pending;
}

/** Whether to show the Fixer Market link. False until the server clearly says yes. */
export function useMarketLink(): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    let active = true;
    fetchSiteSettings()
      .then((d) => { if (active) setShown(d?.marketLink === true); })
      .catch(() => {
        // No answer means no link.
      });
    return () => { active = false; };
  }, []);
  return shown;
}
