import Head from "next/head";
import Link from "next/link";
import type { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { AdminLayout } from "@/components/layout/AdminLayout";
import type { NextPageWithLayout } from "@/types/next";
import { InsightsHeader } from "@/components/admin/insights/InsightsTabBar";
import { useLive } from "@/components/admin/insights/useLive";
import { RecentVisits } from "@/components/admin/insights/RecentVisits";
import type { LiveBreakdownRow, LiveSummary } from "@/lib/analytics/store";

const CHANNEL_LABELS: Record<string, string> = {
  direct: "Direct or unknown",
  organic_search: "Search",
  paid_search: "Paid search",
  organic_social: "Social",
  paid_social: "Paid social",
  email: "Email",
  affiliate: "Affiliate links",
  referral: "Other websites",
  other_campaign: "Other campaigns",
};

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-navy/10 bg-white p-5 dark:border-slate-700 dark:bg-slate-800">
      <h2 className="text-xs font-bold uppercase tracking-wide text-ink-soft dark:text-slate-300">{title}</h2>
      <div className="mt-3">{children}</div>
    </section>
  );
}

function Breakdown({ rows, label = (s: string) => s, empty }: { rows: LiveBreakdownRow[]; label?: (s: string) => string; empty: string }) {
  if (rows.length === 0) return <p className="text-sm text-ink-soft dark:text-slate-300">{empty}</p>;
  const max = Math.max(...rows.map((r) => r.count));
  return (
    <ul className="space-y-2">
      {rows.map((r) => (
        <li key={r.label} className="text-sm">
          <div className="flex items-baseline justify-between gap-3">
            <span className="min-w-0 truncate text-navy dark:text-white" title={label(r.label)}>{label(r.label)}</span>
            <span className="font-bold text-navy dark:text-white">{r.count}</span>
          </div>
          <div className="mt-1 h-1.5 rounded-full bg-cream-panel dark:bg-slate-700" aria-hidden="true">
            <div className="h-1.5 rounded-full bg-forest dark:bg-amber" style={{ width: `${Math.max(4, (r.count / max) * 100)}%` }} />
          </div>
        </li>
      ))}
    </ul>
  );
}

function Trend({ points }: { points: LiveSummary["trend"] }) {
  const max = Math.max(1, ...points.map((p) => p.count));
  const total = points.reduce((n, p) => n + p.count, 0);
  const summary = total === 0
    ? "No visitors were active in the last 30 minutes."
    : `Peak of ${Math.max(...points.map((p) => p.count))} active visitors in the last 30 minutes.`;
  return (
    <div>
      <div role="img" aria-label={summary} className="flex h-32 items-end gap-[3px]">
        {points.map((p) => (
          <div key={p.minute} className="flex h-full min-w-0 flex-1 items-end" title={`${new Date(p.minute).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}: ${p.count}`}>
            <div className="w-full rounded-t bg-forest dark:bg-amber" style={{ height: `${p.count === 0 ? 2 : Math.max(6, (p.count / max) * 100)}%`, opacity: p.count === 0 ? 0.25 : 1 }} />
          </div>
        ))}
      </div>
      <div className="mt-2 flex justify-between text-xs text-ink-soft dark:text-slate-300"><span>30 minutes ago</span><span>Now</span></div>
      <p className="mt-2 text-xs text-ink-soft dark:text-slate-300">{summary}</p>
    </div>
  );
}

const REASONS: Record<string, string> = {
  collection_off: "Analytics collection is turned off, so there is nothing to show yet. A Super Admin can turn it on in Analytics Settings.",
  realtime_off: "Live reporting is turned off in Analytics Settings.",
  error: "Live numbers could not be loaded just now. This page will try again in a few seconds.",
};

const RealtimePage: NextPageWithLayout = () => {
  const live = useLive();
  return (
    <div className="w-full">
      <Head><title>Real-Time Activity | Fixer Nation Insights</title></Head>
      <InsightsHeader
        title="Real-Time Activity"
        intro="Who is on the site right now. Numbers refresh about every 15 seconds without a reload."
      />

      {live.status === "loading" && <p className="text-sm text-ink-soft dark:text-slate-300">Loading live numbers...</p>}

      {live.status === "unavailable" && (
        <div role="status" className="rounded-xl border border-navy/10 bg-white p-6 dark:border-slate-700 dark:bg-slate-800">
          <p className="text-sm text-navy dark:text-white">{REASONS[live.reason] ?? REASONS.error}</p>
          {live.reason !== "error" && (
            <Link href="/admin/insights/settings" className="mt-3 inline-block text-sm font-bold text-navy underline dark:text-sky-200">Open Analytics Settings</Link>
          )}
        </div>
      )}

      {live.status === "ready" && (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <div className="rounded-xl border border-navy/10 bg-white p-5 dark:border-slate-700 dark:bg-slate-800 xl:col-span-1">
              <p className="text-xs font-bold uppercase tracking-wide text-ink-soft dark:text-slate-300">Browsing now</p>
              <p aria-live="polite" className="mt-2 font-display text-6xl text-navy dark:text-white">{live.data.active}</p>
              <p className="mt-1 text-xs text-ink-soft dark:text-slate-300">
                {live.data.active === 0 ? "No one is browsing right now." : `Active in the last ${live.data.windowSeconds} seconds`}
              </p>
            </div>
            <div className="rounded-xl border border-navy/10 bg-white p-5 dark:border-slate-700 dark:bg-slate-800">
              <p className="text-xs font-bold uppercase tracking-wide text-ink-soft dark:text-slate-300">Guests</p>
              <p className="mt-2 font-display text-4xl text-navy dark:text-white">{live.data.guests}</p>
              <p className="mt-1 text-xs text-ink-soft dark:text-slate-300">Not signed in</p>
            </div>
            <div className="rounded-xl border border-navy/10 bg-white p-5 dark:border-slate-700 dark:bg-slate-800">
              <p className="text-xs font-bold uppercase tracking-wide text-ink-soft dark:text-slate-300">Signed in</p>
              <p className="mt-2 font-display text-4xl text-navy dark:text-white">{live.data.members + live.data.signedIn}</p>
              <p className="mt-1 text-xs text-ink-soft dark:text-slate-300">{live.data.members} members, {live.data.signedIn} not yet members</p>
            </div>
            <div className="rounded-xl border border-navy/10 bg-white p-5 dark:border-slate-700 dark:bg-slate-800">
              <p className="text-xs font-bold uppercase tracking-wide text-ink-soft dark:text-slate-300">New visits, last 5 minutes</p>
              <p className="mt-2 font-display text-4xl text-navy dark:text-white">{live.data.newSessionsLast5Min}</p>
              <p className="mt-1 text-xs text-ink-soft dark:text-slate-300">Sessions that just started</p>
            </div>
          </div>

          <div className="mt-6 grid gap-4 lg:grid-cols-2">
            <Card title="Active visitors, last 30 minutes"><Trend points={live.data.trend} /></Card>
            <Card title="Pages being viewed"><Breakdown rows={live.data.byPage} empty="No pages are being viewed right now." /></Card>
            <Card title="Where they came from"><Breakdown rows={live.data.bySource} label={(s) => CHANNEL_LABELS[s] ?? s} empty="No visitors right now." /></Card>
            <Card title="Devices"><Breakdown rows={live.data.byDevice} label={(s) => s.charAt(0).toUpperCase() + s.slice(1)} empty="No visitors right now." /></Card>
            <Card title="Approximate location (state)">
              <Breakdown rows={live.data.byRegion} empty="No location information for current visitors." />
              {live.data.regionGrouped && <p className="mt-3 text-xs text-ink-soft dark:text-slate-300">Places with very few visitors are grouped as Other to protect privacy.</p>}
            </Card>
          </div>

          <RecentVisits />

          <p className="mt-6 text-xs leading-relaxed text-ink-soft dark:text-slate-300">
            These numbers only include visitors who allowed analytics, so the real number of people on the site may be higher.
            A visitor counts as active if their browser checked in during the last {live.data.windowSeconds} seconds while the page was open.
            Several tabs in one browser count once. Staff and test accounts aren&apos;t counted, and neither are known bots. Updated {live.updatedAt.toLocaleTimeString()}.
          </p>
        </>
      )}
    </div>
  );
};

RealtimePage.getLayout = (page) => <AdminLayout darkReady>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps = async (context) => {
  const session = await getServerSession(context.req, context.res, authOptions);
  if (!session || !["ADMIN", "SUPER_ADMIN"].includes(session.user.adminRole)) {
    return { redirect: { destination: `/signin?callbackUrl=${encodeURIComponent(context.resolvedUrl)}`, permanent: false } };
  }
  return { props: {} };
};

export default RealtimePage;
