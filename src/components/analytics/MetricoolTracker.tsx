import { useEffect, useRef } from "react";
import { useRouter } from "next/router";
import { CONSENT_EVENT, getConsent, privacySignalOn } from "@/lib/analytics/consent";
import { METRICOOL_HASH, METRICOOL_SCRIPT_ID, METRICOOL_SCRIPT_SRC, shouldReportToMetricool } from "@/lib/metricool";

type BeTracker = { t: (o: { hash: string }) => void };

// Mounted once in _app. Loads Metricool's script into <head> a single time, and only for a visitor who
// chose "Allow analytics", on a public marketing page of the live site. It reports each page the visitor
// moves to. If anything fails the site carries on as if it were not here.
export function MetricoolTracker() {
  const router = useRouter();
  const routeRef = useRef(router);
  routeRef.current = router;
  const lastSent = useRef<string>("");

  useEffect(() => {
    const report = () => {
      try {
        const r = routeRef.current;
        const ok = shouldReportToMetricool({ consent: getConsent(), privacySignal: privacySignalOn(), hostname: window.location.hostname, routeTemplate: r.pathname });
        if (!ok) return;
        const send = () => {
          const href = window.location.href;
          if (href === lastSent.current) return;
          lastSent.current = href;
          const tracker = (window as unknown as { beTracker?: BeTracker }).beTracker;
          tracker?.t({ hash: METRICOOL_HASH });
        };
        const existing = document.getElementById(METRICOOL_SCRIPT_ID) as HTMLScriptElement | null;
        if (existing) {
          send();
          return;
        }
        const s = document.createElement("script");
        s.id = METRICOOL_SCRIPT_ID;
        s.type = "text/javascript";
        s.src = METRICOOL_SCRIPT_SRC;
        s.async = true;
        s.onload = send;
        document.head.appendChild(s);
      } catch {
        /* ignore */
      }
    };
    report();
    router.events.on("routeChangeComplete", report);
    window.addEventListener(CONSENT_EVENT, report);
    return () => {
      router.events.off("routeChangeComplete", report);
      window.removeEventListener(CONSENT_EVENT, report);
    };
  }, [router.events]);

  return null;
}
