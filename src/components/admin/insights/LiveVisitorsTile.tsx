import Link from "next/link";
import { useEffect, useState } from "react";

type Counts = { active: number; guests: number; signedIn: number; members: number };
type State = { status: "loading" } | { status: "off" } | { status: "error" } | ({ status: "ready" } & Counts);

/** Compact live visitor card for the main admin dashboard. */
export function LiveVisitorsTile() {
  const [s, setS] = useState<State>({ status: "loading" });

  useEffect(() => {
    let alive = true;
    const load = async () => {
      if (document.visibilityState === "hidden") return;
      try {
        const r = await fetch("/api/admin/insights/realtime?compact=1", { cache: "no-store" });
        const j = await r.json();
        if (!alive) return;
        if (r.ok && j.available) setS({ status: "ready", active: j.active, guests: j.guests, signedIn: j.signedIn, members: j.members });
        else setS(j.reason === "error" ? { status: "error" } : { status: "off" });
      } catch {
        if (alive) setS((p) => (p.status === "ready" ? p : { status: "error" }));
      }
    };
    void load();
    const t = setInterval(load, 15_000);
    return () => { alive = false; clearInterval(t); };
  }, []);

  return (
    <section aria-labelledby="live-visitors-title" className="mb-8 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-700 dark:bg-slate-800">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="live-visitors-title" className="text-sm font-semibold text-slate-700 dark:text-slate-200">Live visitors</h2>
        <Link href="/admin/insights/realtime" className="text-xs font-bold text-navy underline dark:text-sky-200">
          Open Real-Time Activity
        </Link>
      </div>
      {s.status === "ready" ? (
        <div className="mt-3 flex flex-wrap items-end gap-x-8 gap-y-2" aria-live="polite">
          <p className="font-display text-4xl text-slate-900 dark:text-slate-100">{s.active}</p>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            {s.active === 0
              ? "No one is browsing right now."
              : `${s.guests} ${s.guests === 1 ? "guest" : "guests"}, ${s.signedIn + s.members} signed in`}
          </p>
        </div>
      ) : (
        <p className="mt-3 text-sm text-slate-600 dark:text-slate-300">
          {s.status === "loading" && "Checking for visitors..."}
          {s.status === "off" && (
            <>Live visitor counts are off. <Link href="/admin/insights/settings" className="font-semibold underline">Analytics Settings</Link> has the switch.</>
          )}
          {s.status === "error" && "Live visitor counts aren't available right now."}
        </p>
      )}
    </section>
  );
}
