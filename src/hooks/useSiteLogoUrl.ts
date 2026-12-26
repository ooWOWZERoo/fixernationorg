import { useEffect, useState } from "react";
import { fetchSiteSettings } from "@/hooks/useSiteSettings";

// This is the original, bundled Fixer Nation brand asset, also used by the
// existing trial landing page. Render it on the server and before any API
// response so an empty test database never shows a placeholder mark.
export const DEFAULT_SITE_LOGO_URL = "/images/trial-landing/fixer-nation-logo.png";
const CACHE_KEY = "site_logo_url";

export function useSiteLogoUrl(): string {
  const [logoUrl, setLogoUrl] = useState(DEFAULT_SITE_LOGO_URL);

  useEffect(() => {
    let active = true;
    try {
      const cached = window.localStorage.getItem(CACHE_KEY);
      if (cached) setLogoUrl(cached);
    } catch {
      // Storage can be unavailable in private browsing; the bundled logo works.
    }

    fetchSiteSettings()
      .then((d) => {
        if (!active || !d) return;
        const configured = typeof d.logoUrl === "string" && d.logoUrl.trim() ? d.logoUrl : null;
        setLogoUrl(configured ?? DEFAULT_SITE_LOGO_URL);
        try {
          if (configured) window.localStorage.setItem(CACHE_KEY, configured);
          else window.localStorage.removeItem(CACHE_KEY);
        } catch {
          // Logo rendering does not depend on storage.
        }
      })
      .catch(() => {
        // Keep the last known logo (or the bundled official default).
      });

    return () => { active = false; };
  }, []);

  return logoUrl;
}
