import { useState } from "react";
import type { RecentVisit } from "@/lib/analytics/store";

interface Payload {
  ipRecording: boolean;
  ipRetentionDays: number;
  rows: RecentVisit[];
  error?: boolean;
}

const AUTH_LABEL: Record<string, string> = { guest: "Guest", signed_in: "Signed in", member: "Member" };

function place(v: RecentVisit): string {
  const parts = [v.city, v.region, v.country].filter(Boolean);
  return parts.length > 0 ? parts.join(", ") : "Unknown";
}

// Loaded only when asked for (not on a timer), so an address is only fetched
// when a Super Admin chooses to look, and each look is audited server-side.
export function RecentVisits() {
  const [state, setState] = useState<"idle" | "loading" | "denied" | "failed" | "ready">("idle");
  const [data, setData] = useState<Payload | null>(null);

  async function load() {
    setState("loading");
    try {
      const r = await fetch("/api/admin/insights/visits", { credentials: "same-origin" });
      if (r.status === 403) return setState("denied");
      const d = (await r.json()) as Payload;
      if (!r.ok || d.error) return setState("failed");
      setData(d);
      setState("ready");
    } catch {
      setState("failed");
    }
  }

  return (
    <section aria-labelledby="recent-visits-title" className="mt-6 rounded-xl border border-navy/10 bg-white p-5 dark:border-slate-700 dark:bg-slate-800">
      <h2 id="recent-visits-title" className="text-xs font-bold uppercase tracking-wide text-ink-soft dark:text-slate-300">Recent visits (Super Admin)</h2>
      <p className="mt-2 text-sm text-ink-soft dark:text-slate-300">
        The newest 100 visits with IP address and city. Only visitors who allowed analytics appear. Each time you open this list it is written to the audit log.
      </p>

      {state !== "ready" && (
        <button
          type="button"
          onClick={load}
          disabled={state === "loading"}
          className="mt-3 rounded-lg bg-amber px-4 py-2 text-sm font-bold text-navy-dark hover:bg-amber-dark disabled:opacity-60"
        >
          {state === "loading" ? "Loading..." : "Show recent visits"}
        </button>
      )}
      {state === "denied" && <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-300">Only a Super Admin can view IP addresses.</p>}
      {state === "failed" && <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-300">The list could not be loaded just now. Try again in a moment.</p>}

      {state === "ready" && data && (
        <>
          {!data.ipRecording && (
            <p role="status" className="mt-3 rounded-lg bg-amber/15 p-3 text-sm text-navy dark:text-white">
              IP recording is off, so new visits have no address. Turn on "Record IP address and city" in Analytics Settings. Visits recorded earlier may still show an address until it is erased after {data.ipRetentionDays} days.
            </p>
          )}
          {data.rows.length === 0 ? (
            <p className="mt-3 text-sm text-ink-soft dark:text-slate-300">No visits recorded yet.</p>
          ) : (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full min-w-[720px] text-left text-sm">
                <thead className="border-b border-navy/10 text-xs uppercase tracking-wide text-ink-soft dark:border-slate-700 dark:text-slate-300">
                  <tr>
                    <th scope="col" className="px-3 py-2">Started</th>
                    <th scope="col" className="px-3 py-2">IP address</th>
                    <th scope="col" className="px-3 py-2">Location</th>
                    <th scope="col" className="px-3 py-2">Landing page</th>
                    <th scope="col" className="px-3 py-2">Device</th>
                    <th scope="col" className="px-3 py-2">Who</th>
                  </tr>
                </thead>
                <tbody>
                  {data.rows.map((v, i) => (
                    <tr key={`${v.startedAt}-${i}`} className="border-b border-navy/10 dark:border-slate-700">
                      <td className="whitespace-nowrap px-3 py-2 text-navy dark:text-white">{new Date(v.startedAt).toLocaleString([], { dateStyle: "short", timeStyle: "short" })}</td>
                      <td className="whitespace-nowrap px-3 py-2 font-mono text-xs text-navy dark:text-white">{v.ipAddress ?? "Not recorded"}</td>
                      <td className="px-3 py-2 text-ink-soft dark:text-slate-300">{place(v)}</td>
                      <td className="max-w-[16rem] truncate px-3 py-2 text-ink-soft dark:text-slate-300" title={v.landingPath ?? ""}>{v.landingPath ?? "Unknown"}</td>
                      <td className="px-3 py-2 text-ink-soft dark:text-slate-300">{[v.deviceCategory, v.browser].filter(Boolean).join(", ") || "Unknown"}</td>
                      <td className="px-3 py-2 text-ink-soft dark:text-slate-300">{AUTH_LABEL[v.authState] ?? v.authState}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}
