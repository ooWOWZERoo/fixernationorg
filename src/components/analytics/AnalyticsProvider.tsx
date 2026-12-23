import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/router";
import { normalizePath } from "@/lib/analytics/sanitize";
import { Tracker } from "@/lib/analytics/tracker";
import {
  CONSENT_EVENT, OPEN_PREFERENCES_EVENT, getConsent, getPublicConfig, privacySignalOn, setConsent,
  type PublicConfig,
} from "@/lib/analytics/consent";

// Mounted once in _app. It asks for permission first, starts the tracker only
// after a yes, and stops it the moment the answer changes. If anything in here
// fails, the site carries on as if it were not there.

function slugOf(query: Record<string, string | string[] | undefined>): string | undefined {
  const s = query.slug;
  return typeof s === "string" ? s : undefined;
}

export function AnalyticsProvider() {
  const router = useRouter();
  const tracker = useRef<Tracker | null>(null);
  const [config, setConfig] = useState<PublicConfig | null>(null);
  const [showBanner, setShowBanner] = useState(false);
  const routeRef = useRef(router);
  routeRef.current = router;

  const pageIsTrackable = normalizePath(router.pathname) !== null || router.pathname === "/404" || router.pathname === "/_error";

  // Load what the server allows, once.
  useEffect(() => {
    let alive = true;
    getPublicConfig().then((c) => alive && setConfig(c)).catch(() => undefined);
    return () => { alive = false; };
  }, []);

  // Start or stop the tracker whenever the settings or the visitor's choice change.
  useEffect(() => {
    if (!config?.enabled) return;
    const apply = () => {
      try {
        const consent = getConsent();
        if (consent === "granted") {
          if (!tracker.current) {
            const r = routeRef.current;
            tracker.current = new Tracker();
            tracker.current.start({ pathname: r.pathname, asPath: r.asPath, slug: slugOf(r.query) }, config.heartbeatSeconds);
          }
        } else if (tracker.current) {
          tracker.current.stop();
          tracker.current = null;
          void fetch("/api/analytics/collect", { method: "DELETE", credentials: "same-origin" }).catch(() => undefined);
        }
        setShowBanner(consent === null && !privacySignalOn());
      } catch {
        /* ignore */
      }
    };
    apply();
    window.addEventListener(CONSENT_EVENT, apply);
    const reopen = () => setShowBanner(true);
    window.addEventListener(OPEN_PREFERENCES_EVENT, reopen);
    return () => {
      window.removeEventListener(CONSENT_EVENT, apply);
      window.removeEventListener(OPEN_PREFERENCES_EVENT, reopen);
      tracker.current?.stop();
      tracker.current = null;
    };
  }, [config]);

  // Count each page once as the visitor moves around.
  useEffect(() => {
    const onDone = () => {
      const r = routeRef.current;
      tracker.current?.pageView({ pathname: r.pathname, asPath: r.asPath, slug: slugOf(r.query) });
    };
    router.events.on("routeChangeComplete", onDone);
    return () => router.events.off("routeChangeComplete", onDone);
  }, [router.events]);

  if (!config?.enabled || !showBanner || !pageIsTrackable) return null;

  return (
    <div
      role="dialog"
      aria-labelledby="fn-consent-title"
      aria-describedby="fn-consent-body"
      className="fixed inset-x-3 bottom-3 z-50 mx-auto max-w-2xl rounded-2xl border border-navy/15 bg-white p-5 shadow-xl sm:inset-x-6 sm:bottom-6"
    >
      <h2 id="fn-consent-title" className="font-display text-xl font-normal text-navy">Help us make Fixer Nation better</h2>
      <p id="fn-consent-body" className="mt-2 text-sm leading-relaxed text-ink-soft">
        We'd like to count visits and see which pages help people most. We use our own tools and never sell your
        information, and nothing you type is read. You can change your mind anytime from Privacy choices at the
        bottom of any page.{" "}
        <Link href="/cookie-policy" className="font-semibold text-navy underline">How this works</Link>
      </p>
      <div className="mt-4 flex flex-wrap gap-3">
        <button
          type="button"
          onClick={() => { setConsent("granted"); setShowBanner(false); }}
          className="rounded-lg bg-amber px-4 py-2.5 text-sm font-bold text-navy-dark hover:bg-amber-dark"
        >
          Allow analytics
        </button>
        <button
          type="button"
          onClick={() => { setConsent("declined"); setShowBanner(false); }}
          className="rounded-lg border border-navy/20 px-4 py-2.5 text-sm font-bold text-navy hover:bg-cream-panel"
        >
          No thanks
        </button>
      </div>
    </div>
  );
}
