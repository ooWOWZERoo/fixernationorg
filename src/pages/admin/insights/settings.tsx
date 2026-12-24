import Head from "next/head";
import { useState } from "react";
import type { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { AdminLayout } from "@/components/layout/AdminLayout";
import type { NextPageWithLayout } from "@/types/next";
import { InsightsHeader } from "@/components/admin/insights/InsightsTabBar";
import { StatusChip, type Tone } from "@/components/dashboard/parts";
import { LIMITS, SUPER_ADMIN_ONLY_KEYS, type AnalyticsConfig } from "@/lib/analytics/config";
import { clearConfigCache, health as loadHealth, loadConfig, type HealthReport } from "@/lib/analytics/store";

interface Props {
  config: AnalyticsConfig;
  canEditSensitive: boolean;
  health: HealthReport | null;
}

const ZONES = [
  "America/New_York", "America/Chicago", "America/Denver", "America/Phoenix", "America/Los_Angeles",
  "America/Anchorage", "Pacific/Honolulu", "UTC",
];

type NumKey = keyof typeof LIMITS;
const NUMBER_FIELDS: { key: NumKey; label: string; help: string; unit: string }[] = [
  { key: "heartbeatSeconds", label: "Check-in interval", unit: "seconds", help: "How often an open page tells us the visitor is still there." },
  { key: "activeWindowSeconds", label: "Counts as active for", unit: "seconds", help: "A visitor is live if their browser checked in this recently." },
  { key: "sessionInactivityMinutes", label: "A visit ends after", unit: "idle minutes", help: "After this much quiet time, the next page view starts a new visit." },
  { key: "eventRetentionDays", label: "Keep detailed events for", unit: "days", help: "Older detail is deleted automatically every hour." },
  { key: "sessionRetentionDays", label: "Keep visit records for", unit: "days", help: "Visit and visitor records older than this are deleted." },
  { key: "expectedDailyVisitors", label: "Expected visitors per day", unit: "visitors", help: "Only used to judge whether a quiet stretch is normal. It does not limit anything." },
  { key: "minCellSize", label: "Smallest place shown on its own", unit: "visitors", help: "Locations with fewer live visitors are grouped as Other." },
  { key: "ipRetentionDays", label: "Erase stored IP addresses after", unit: "days", help: "The IP address and city on a visit are erased after this long. The visit itself stays until its own retention ends. The privacy policy says 30 days, so update it if you change this." },
];

const TOGGLES: { key: "enabled" | "realtimeEnabled" | "excludeStaff" | "excludeTestAccounts" | "botFiltering" | "collectIpAddress"; label: string; help: string }[] = [
  { key: "enabled", label: "Collect analytics", help: "Counts visits from people who allow analytics. Nothing is collected while this is off." },
  { key: "realtimeEnabled", label: "Show live visitors", help: "Turns the live visitor count and its check-ins on or off." },
  { key: "excludeStaff", label: "Leave out staff", help: "Admins and Super Admins are not counted." },
  { key: "excludeTestAccounts", label: "Leave out test accounts", help: "QA and preview test accounts are not counted." },
  { key: "botFiltering", label: "Leave out known bots", help: "Crawlers, monitors and automated browsers are not counted." },
  { key: "collectIpAddress", label: "Record IP address and city", help: "Saves the IP address and city of each new visit, only for people who allowed analytics. Super Admins can see them under Recent visits on Real-Time Activity. Turn this on only after the privacy policy wording has been approved and published." },
];

const LEVEL_TONE: Record<string, { tone: Tone; text: string }> = {
  ok: { tone: "ok", text: "Healthy" },
  watch: { tone: "watch", text: "Worth a look" },
  problem: { tone: "action", text: "Needs attention" },
  off: { tone: "neutral", text: "Collection is off" },
};

function when(iso: string | null): string {
  if (!iso) return "Never";
  return new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}

const SettingsPage: NextPageWithLayout<Props> = ({ config: initial, canEditSensitive, health: initialHealth }) => {
  const [config, setConfig] = useState<AnalyticsConfig>(initial);
  const [health, setHealth] = useState<HealthReport | null>(initialHealth);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const locked = (key: string) => !canEditSensitive && (SUPER_ADMIN_ONLY_KEYS as string[]).includes(key);

  async function refresh() {
    try {
      const r = await fetch("/api/admin/insights/settings", { cache: "no-store" });
      if (r.ok) setHealth((await r.json()).health);
    } catch { /* keep what is shown */ }
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setMessage(null);
    try {
      const r = await fetch("/api/admin/insights/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(config),
      });
      const j = await r.json();
      if (!r.ok) setMessage({ ok: false, text: j.error ?? "The settings could not be saved." });
      else {
        setConfig(j.config);
        setMessage({ ok: true, text: j.changed.length ? "Saved. Changes can take up to a minute to reach every visitor." : "Nothing was changed." });
        void refresh();
      }
    } catch {
      setMessage({ ok: false, text: "The settings could not be saved. Check your connection and try again." });
    } finally {
      setSaving(false);
    }
  }

  const level = health ? LEVEL_TONE[health.freshness] : null;

  return (
    <div className="w-full">
      <Head><title>Analytics Settings | Fixer Nation Insights</title></Head>
      <InsightsHeader
        title="Analytics Settings"
        intro="Choose what Fixer Nation Insights collects and how long it keeps it, and check that it's working. Every change is saved to the audit log."
      />

      <section aria-labelledby="health-title" className="mb-8 rounded-xl border border-navy/10 bg-white p-5 dark:border-slate-700 dark:bg-slate-800 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="health-title" className="font-display text-2xl font-normal text-navy dark:text-white">System health</h2>
          <div className="flex items-center gap-3">
            {level && <StatusChip tone={level.tone}>{level.text}</StatusChip>}
            <button type="button" onClick={refresh} className="rounded-lg border border-navy/15 px-3 py-1.5 text-xs font-bold text-navy hover:bg-cream-panel dark:border-slate-600 dark:text-sky-200 dark:hover:bg-slate-700">Refresh</button>
          </div>
        </div>
        {!health ? (
          <p className="mt-4 text-sm text-ink-soft dark:text-slate-300">Health details could not be loaded.</p>
        ) : (
          <dl className="mt-4 grid gap-x-8 gap-y-3 text-sm sm:grid-cols-2">
            <div><dt className="text-xs font-bold uppercase tracking-wide text-ink-soft dark:text-slate-300">Last event received</dt><dd className="text-navy dark:text-white">{when(health.lastEventAt)}</dd></div>
            <div><dt className="text-xs font-bold uppercase tracking-wide text-ink-soft dark:text-slate-300">Last live check-in</dt><dd className="text-navy dark:text-white">{when(health.lastHeartbeatAt)}</dd></div>
            <div><dt className="text-xs font-bold uppercase tracking-wide text-ink-soft dark:text-slate-300">Visits in the last 24 hours</dt><dd className="text-navy dark:text-white">{health.counts.sessionsToday}</dd></div>
            <div><dt className="text-xs font-bold uppercase tracking-wide text-ink-soft dark:text-slate-300">Browsing now</dt><dd className="text-navy dark:text-white">{health.counts.activeNow}</dd></div>
            <div><dt className="text-xs font-bold uppercase tracking-wide text-ink-soft dark:text-slate-300">Problems in the last 24 hours</dt><dd className="text-navy dark:text-white">{health.failuresLast24h === 0 ? "None" : `${health.failuresLast24h}${health.lastFailure ? `, latest: ${health.lastFailure.kind} at ${when(health.lastFailure.at)}` : ""}`}</dd></div>
            <div><dt className="text-xs font-bold uppercase tracking-wide text-ink-soft dark:text-slate-300">Cleanup job</dt><dd className="text-navy dark:text-white">{health.maintenance ? `${health.maintenance.status.toLowerCase()}, last ran ${when(health.maintenance.lastRunAt)}${health.maintenance.error ? ` (${health.maintenance.error})` : ""}` : "Has not run yet"}</dd></div>
          </dl>
        )}
        {health && health.collectionEnabled && (
          <p className="mt-4 text-xs text-ink-soft dark:text-slate-300">
            With about {config.expectedDailyVisitors} visitors a day, a gap of up to {Math.round(health.staleAfterMinutes / 60 * 10) / 10} hours between events is normal.
          </p>
        )}
      </section>

      <form onSubmit={save} className="rounded-xl border border-navy/10 bg-white p-5 dark:border-slate-700 dark:bg-slate-800 sm:p-6">
        <h2 className="font-display text-2xl font-normal text-navy dark:text-white">Collection settings</h2>
        {!canEditSensitive && (
          <p className="mt-2 text-sm text-ink-soft dark:text-slate-300">Settings marked with a lock can only be changed by a Super Admin.</p>
        )}

        <fieldset className="mt-5 space-y-4">
          <legend className="sr-only">Switches</legend>
          {TOGGLES.map((t) => (
            <label key={t.key} className="flex items-start gap-3 text-sm">
              <input
                type="checkbox"
                checked={config[t.key]}
                disabled={locked(t.key)}
                onChange={(e) => setConfig((c) => ({ ...c, [t.key]: e.target.checked }))}
                className="mt-1 h-4 w-4 rounded border-navy/30"
              />
              <span>
                <span className="font-semibold text-navy dark:text-white">{t.label}{locked(t.key) ? " (locked)" : ""}</span>
                <span className="block text-xs text-ink-soft dark:text-slate-300">{t.help}</span>
              </span>
            </label>
          ))}
        </fieldset>

        <div className="mt-6 grid gap-5 sm:grid-cols-2">
          {NUMBER_FIELDS.map((f) => (
            <label key={f.key} className="block text-sm">
              <span className="font-semibold text-navy dark:text-white">{f.label}{locked(f.key) ? " (locked)" : ""}</span>
              <span className="mt-1 flex items-center gap-2">
                <input
                  type="number"
                  min={LIMITS[f.key].min}
                  max={LIMITS[f.key].max}
                  value={config[f.key]}
                  disabled={locked(f.key)}
                  onChange={(e) => setConfig((c) => ({ ...c, [f.key]: Number(e.target.value) }))}
                  className="w-32 rounded-lg border-navy/15 text-sm"
                />
                <span className="text-xs text-ink-soft dark:text-slate-300">{f.unit} ({LIMITS[f.key].min} to {LIMITS[f.key].max.toLocaleString()})</span>
              </span>
              <span className="mt-1 block text-xs text-ink-soft dark:text-slate-300">{f.help}</span>
            </label>
          ))}
          <label className="block text-sm">
            <span className="font-semibold text-navy dark:text-white">Reporting timezone</span>
            <select
              value={config.reportingTimezone}
              onChange={(e) => setConfig((c) => ({ ...c, reportingTimezone: e.target.value }))}
              className="mt-1 block w-64 rounded-lg border-navy/15 text-sm"
            >
              {(ZONES.includes(config.reportingTimezone) ? ZONES : [config.reportingTimezone, ...ZONES]).map((z) => <option key={z} value={z}>{z.replace(/_/g, " ")}</option>)}
            </select>
            <span className="mt-1 block text-xs text-ink-soft dark:text-slate-300">Used for the dates in reports. Eastern time unless changed.</span>
          </label>
          <label className="block text-sm sm:col-span-2">
            <span className="font-semibold text-navy dark:text-white">Weekly summary email{locked("weeklySummaryRecipients") ? " (locked)" : ""}</span>
            <textarea
              rows={2}
              value={config.weeklySummaryRecipients}
              disabled={locked("weeklySummaryRecipients")}
              onChange={(e) => setConfig((c) => ({ ...c, weeklySummaryRecipients: e.target.value }))}
              placeholder="name@example.com, another@example.com"
              aria-describedby="weekly-help"
              className="mt-1 block w-full max-w-xl rounded-lg border-navy/15 text-sm"
            />
            <span id="weekly-help" className="mt-1 block text-xs text-ink-soft dark:text-slate-300">
              Addresses that get a short summary every Monday morning (Eastern time), covering the last seven days. Leave it empty and nothing is sent. Up to 10 addresses, separated by commas. The same findings are always on the Growth Insights page.
            </span>
          </label>
          <label className="block text-sm sm:col-span-2">
            <span className="font-semibold text-navy dark:text-white">Leave out these IP addresses{locked("excludedIpAddresses") ? " (locked)" : ""}</span>
            <textarea
              rows={2}
              value={config.excludedIpAddresses}
              disabled={locked("excludedIpAddresses")}
              onChange={(e) => setConfig((c) => ({ ...c, excludedIpAddresses: e.target.value }))}
              placeholder="203.0.113.10, 2001:db8::1"
              aria-describedby="excluded-ip-help"
              className="mt-1 block w-full max-w-xl rounded-lg border-navy/15 text-sm"
            />
            <span id="excluded-ip-help" className="mt-1 block text-xs text-ink-soft dark:text-slate-300">
              Visits from these addresses are never counted, for example your office or home connection. Exact addresses only (IPv4 or IPv6), up to 50, separated by commas. Anything that is not an address is dropped when you save. This works even while IP recording is off, and the address is never stored.
            </span>
          </label>
        </div>

        <div className="mt-6 flex flex-wrap items-center gap-4">
          <button type="submit" disabled={saving} className="rounded-lg bg-amber px-5 py-2.5 text-sm font-bold text-navy-dark hover:bg-amber-dark disabled:opacity-60">
            {saving ? "Saving..." : "Save settings"}
          </button>
          {message && (
            <p role="status" className={`text-sm ${message.ok ? "text-forest dark:text-green-300" : "text-red-700 dark:text-red-300"}`}>{message.text}</p>
          )}
        </div>
      </form>
    </div>
  );
};

SettingsPage.getLayout = (page) => <AdminLayout darkReady>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps<Props> = async (context) => {
  const session = await getServerSession(context.req, context.res, authOptions);
  if (!session || !["ADMIN", "SUPER_ADMIN"].includes(session.user.adminRole)) {
    return { redirect: { destination: `/signin?callbackUrl=${encodeURIComponent(context.resolvedUrl)}`, permanent: false } };
  }
  clearConfigCache();
  const config = await loadConfig(db);
  const health = await loadHealth(db, config).catch(() => null);
  return { props: { config, canEditSensitive: session.user.adminRole === "SUPER_ADMIN", health } };
};

export default SettingsPage;
