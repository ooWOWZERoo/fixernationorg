import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/router";
import { AnimatedNumber } from "./AnimatedNumber";
import { ProgressRing } from "./ProgressRing";

export type Tone = "action" | "watch" | "ok" | "neutral";

const CHIP: Record<Tone, { cls: string; icon: string }> = {
  action: { cls: "bg-red-50 text-red-800 dark:bg-red-950 dark:text-red-200", icon: "▲" },
  watch: { cls: "bg-amber-50 text-amber-900 dark:bg-amber-950 dark:text-amber-200", icon: "◆" },
  ok: { cls: "bg-green-50 text-green-800 dark:bg-green-950 dark:text-green-200", icon: "✓" },
  neutral: { cls: "bg-slate-100 text-slate-700 dark:bg-slate-700 dark:text-slate-200", icon: "○" },
};

// Status by shape and word, never colour alone.
export function StatusChip({ tone, children }: { tone: Tone; children: React.ReactNode }) {
  const t = CHIP[tone];
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold ${t.cls}`}>
      <span aria-hidden="true">{t.icon}</span>
      {children}
    </span>
  );
}

export function Panel({
  title,
  action,
  children,
  className = "",
}: {
  title: string;
  action?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section
      className={`mb-8 overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800 ${className}`}
    >
      <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4 dark:border-slate-700">
        <h2 className="text-sm font-semibold text-slate-700 dark:text-slate-200">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

export function StatCard({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-700 dark:bg-slate-800">
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">{label}</p>
      <AnimatedNumber value={value} className="mt-2 block font-display text-4xl text-slate-900 dark:text-slate-100" />
    </div>
  );
}

// The one big card on the page: answers "what needs me today?".
export function HeroCard({
  eyebrow,
  value,
  line,
  href,
  linkLabel,
  needsAction,
}: {
  eyebrow: string;
  value: number;
  line: string;
  href: string;
  linkLabel: string;
  needsAction: boolean;
}) {
  return (
    <div className="mb-8 rounded-2xl bg-navy p-6 text-white shadow-[0_16px_34px_-22px_rgba(20,40,56,0.5)] dark:bg-navy-dark dark:ring-1 dark:ring-white/10 lg:p-8">
      <p className="flex items-center gap-2 text-xs font-extrabold uppercase tracking-wider text-amber">
        {needsAction && (
          <span aria-hidden="true" className="h-2 w-2 rounded-full bg-amber motion-safe:animate-pulse" />
        )}
        {eyebrow}
      </p>
      <AnimatedNumber value={value} className="mt-3 block font-display text-6xl leading-none text-white" />
      <p className="mt-3 text-sm text-slate-200">{line}</p>
      <Link
        href={href}
        className="mt-5 inline-block rounded-lg bg-amber px-4 py-2 text-sm font-bold text-navy-dark no-underline transition-colors hover:bg-amber-dark"
      >
        {linkLabel}
      </Link>
    </div>
  );
}

export function InsightCard({
  tone,
  text,
  href,
  linkLabel,
}: {
  tone: "action" | "watch";
  text: string;
  href: string;
  linkLabel: string;
}) {
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3.5">
      <StatusChip tone={tone}>{tone === "action" ? "Act now" : "Keep an eye on"}</StatusChip>
      <p className="min-w-0 flex-1 text-sm text-slate-800 dark:text-slate-100">{text}</p>
      <Link
        href={href}
        className="text-sm font-semibold text-navy underline underline-offset-2 hover:text-navy-dark dark:text-sky-300 dark:hover:text-sky-200"
      >
        {linkLabel}
      </Link>
    </li>
  );
}

function ago(from: number, now: number): string {
  const mins = Math.floor((now - from) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.floor(mins / 60);
  return `${hrs} h ago`;
}

// Honest freshness: the numbers are loaded when the page opens, so say so and
// let the person reload them. No fake real-time.
export function FreshnessBar({ loadedAt }: { loadedAt: string }) {
  const router = useRouter();
  const [now, setNow] = useState(() => Date.now());
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    const id = window.setInterval(() => {
      if (!document.hidden) setNow(Date.now());
    }, 30000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    setNow(Date.now());
    setRefreshing(false);
  }, [loadedAt]);

  return (
    <div className="flex items-center gap-3 text-xs text-slate-600 dark:text-slate-300">
      <span>Updated {ago(new Date(loadedAt).getTime(), now)}</span>
      <button
        type="button"
        disabled={refreshing}
        onClick={() => {
          setRefreshing(true);
          router.replace(router.asPath).finally(() => setRefreshing(false));
        }}
        className="rounded-md border border-slate-300 bg-white px-2.5 py-1 font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
      >
        {refreshing ? "Refreshing…" : "Refresh"}
      </button>
    </div>
  );
}

// "Worth a look" list for member pages: a few short, factual lines with a link.
export function NudgeList({
  items,
}: {
  items: { id: string; text: string; href?: string; linkLabel?: string }[];
}) {
  if (items.length === 0) return null;
  return (
    <div className="mt-6 rounded-2xl border border-navy/10 bg-white p-5">
      <p className="mb-3 text-xs font-bold uppercase tracking-widest text-navy">Worth a look</p>
      <ul className="divide-y divide-navy/10">
        {items.map((i) => (
          <li key={i.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0">
            <StatusChip tone="watch">Heads up</StatusChip>
            <p className="min-w-0 flex-1 text-sm text-ink">{i.text}</p>
            {i.href && i.linkLabel && (
              <Link href={i.href} className="text-sm font-semibold text-navy underline underline-offset-2 hover:text-navy-dark">
                {i.linkLabel}
              </Link>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

// Result of a save: icon plus word, announced to screen readers.
// Success is a polite status; a failure is an alert.
export function FormMessage({ ok, children }: { ok: boolean; children: React.ReactNode }) {
  return (
    <p role={ok ? "status" : "alert"} className={`mt-1.5 text-sm font-semibold ${ok ? "text-green-700" : "text-red-700"}`}>
      <span aria-hidden="true">{ok ? "✓ " : "! "}</span>
      {children}
    </p>
  );
}

// Hero with a progress ring: for a page whose main question is "how far along am I?".
// The title is the page's one heading for this object; the ring is a picture of the counts.
export function RingHeroCard({
  eyebrow,
  title,
  line,
  ring,
  children,
}: {
  eyebrow: string;
  title: string;
  line: string;
  ring: { value: number; total: number; label: string } | null;
  children?: React.ReactNode;
}) {
  return (
    <div className="rounded-2xl bg-navy p-6 text-white shadow-[0_16px_34px_-22px_rgba(20,40,56,0.5)] lg:p-8">
      <div className="flex flex-wrap items-center justify-between gap-6">
        <div className="min-w-0 flex-1">
          <p className="text-xs font-extrabold uppercase tracking-wider text-amber">{eyebrow}</p>
          <h2 className="mt-2 break-words font-display text-3xl leading-tight text-white">{title}</h2>
          <p className="mt-3 text-sm text-slate-200">{line}</p>
          {children && <div className="mt-5 flex flex-wrap items-center gap-3">{children}</div>}
        </div>
        {ring && <ProgressRing value={ring.value} total={ring.total} label={ring.label} />}
      </div>
    </div>
  );
}

// A stat that is also a filter: pressing it narrows the list below; pressing it again clears it.
export function FilterStatCard({
  label,
  value,
  hint,
  active,
  onClick,
}: {
  label: string;
  value: number;
  hint?: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`rounded-xl border bg-white p-5 text-left hover:bg-slate-50 dark:bg-slate-800 dark:hover:bg-slate-700 ${
        active
          ? "border-navy ring-2 ring-navy dark:border-sky-300 dark:ring-sky-300"
          : "border-slate-200 dark:border-slate-700"
      }`}
    >
      <span className="block text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">{label}</span>
      <AnimatedNumber value={value} className="mt-2 block font-display text-4xl text-slate-900 dark:text-slate-100" />
      {hint && <span className="mt-1 block text-xs text-slate-600 dark:text-slate-300">{hint}</span>}
    </button>
  );
}

export interface StatTileData {
  label: string;
  // A number counts up; a string (money, a percent, "3d") shows as written.
  value: number | string;
  hint?: string;
  // action = needs you now, watch = keep an eye on it. Leave off for a plain stat.
  tone?: "action" | "watch";
  href?: string;
}

function StatTile({ label, value, hint, tone, href }: StatTileData) {
  const ring =
    tone === "action"
      ? "border-red-300 dark:border-red-800"
      : tone === "watch"
        ? "border-amber-300 dark:border-amber-700"
        : "border-slate-200 dark:border-slate-700";
  const body = (
    <>
      <span className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">{label}</span>
        {tone && (
          <span
            className={`text-xs font-bold ${tone === "action" ? "text-red-700 dark:text-red-300" : "text-amber-800 dark:text-amber-300"}`}
          >
            <span aria-hidden="true">{tone === "action" ? "▲ " : "◆ "}</span>
            {tone === "action" ? "Act now" : "Watch"}
          </span>
        )}
      </span>
      {typeof value === "number" ? (
        <AnimatedNumber value={value} className="mt-2 block font-display text-3xl text-slate-900 dark:text-slate-100" />
      ) : (
        <span className="mt-2 block font-display text-3xl tabular-nums text-slate-900 dark:text-slate-100">{value}</span>
      )}
      {hint && <span className="mt-1 block text-xs text-slate-600 dark:text-slate-300">{hint}</span>}
    </>
  );
  const cls = `block rounded-xl border bg-white p-4 text-left no-underline dark:bg-slate-800 ${ring}`;
  return href ? (
    <Link href={href} className={`${cls} hover:bg-slate-50 dark:hover:bg-slate-700`}>
      {body}
    </Link>
  ) : (
    <div className={cls}>{body}</div>
  );
}

// A row of standard stat cards for the top of a list page. Pass 2 to 6 tiles.
export function StatStrip({ tiles, className = "" }: { tiles: StatTileData[]; className?: string }) {
  if (tiles.length === 0) return null;
  const cols =
    tiles.length >= 5 ? "lg:grid-cols-5" : tiles.length === 4 ? "lg:grid-cols-4" : tiles.length === 3 ? "lg:grid-cols-3" : "lg:grid-cols-2";
  return (
    <div className={`mb-6 grid grid-cols-2 gap-3 ${cols} ${className}`}>
      {tiles.map((t) => (
        <StatTile key={t.label} {...t} />
      ))}
    </div>
  );
}

export interface InsightData {
  id: string;
  tone: "action" | "watch";
  text: string;
  href: string;
  linkLabel: string;
}

// "What to look at": one to three plain sentences, each with a number and a link.
// Renders nothing when there is nothing to say.
export function InsightPanel({ insights, title = "What to look at" }: { insights: InsightData[]; title?: string }) {
  if (insights.length === 0) return null;
  return (
    <Panel title={title} className="!mb-6">
      <ul className="divide-y divide-slate-100 dark:divide-slate-700">
        {insights.slice(0, 3).map((i) => (
          <InsightCard key={i.id} tone={i.tone} text={i.text} href={i.href} linkLabel={i.linkLabel} />
        ))}
      </ul>
    </Panel>
  );
}
