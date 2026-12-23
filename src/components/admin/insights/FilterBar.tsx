import { useState } from "react";
import { PRESETS, type Compare, type Preset } from "@/lib/analytics/ranges";
import { AUTH_STATES, CHANNELS, DEVICES, FILTER_LABELS, VISITOR_TYPES, type ReportFilters } from "@/lib/analytics/filters";
import { AUTH_LABELS, CHANNEL_LABELS, DEVICE_LABELS, VISITOR_LABELS } from "@/lib/analytics/labels";
import { formatRange } from "@/lib/analytics/ranges";
import { US_STATES } from "@/lib/us-states";
import type { ReportMeta } from "./useReport";

const field = "rounded-lg border border-navy/15 bg-white px-3 py-2 text-sm text-navy dark:border-slate-600 dark:bg-slate-900 dark:text-white";
const label = "mb-1 block text-xs font-bold uppercase tracking-wide text-ink-soft dark:text-slate-300";

interface Props {
  meta: ReportMeta | null;
  query: Record<string, string | string[] | undefined>;
  filters: ReportFilters;
  setQuery: (patch: Record<string, string | undefined>) => void;
  reset: () => void;
  /** Which controls make sense for this report. */
  show?: { compare?: boolean; filters?: boolean };
}

function valueLabel(key: keyof ReportFilters, v: string): string {
  if (key === "channel") return CHANNEL_LABELS[v] ?? v;
  if (key === "device") return DEVICE_LABELS[v] ?? v;
  if (key === "auth") return AUTH_LABELS[v] ?? v;
  if (key === "visitor") return VISITOR_LABELS[v] ?? v;
  return v;
}

export function FilterBar({ meta, query, filters, setQuery, reset, show = { compare: true, filters: true } }: Props) {
  const preset = (typeof query.preset === "string" ? query.preset : "last30") as Preset;
  const compare = (typeof query.compare === "string" ? query.compare : "previous") as Compare;
  const [more, setMore] = useState(Boolean(filters.campaign || filters.source || filters.landing));
  const active = Object.entries(filters) as [keyof ReportFilters, string][];
  const custom = preset === "custom";

  const select = (key: keyof ReportFilters, name: string, options: { value: string; label: string }[]) => (
    <div>
      <label className={label} htmlFor={`f-${key}`}>{name}</label>
      <select id={`f-${key}`} className={field} value={filters[key] ?? ""} onChange={(e) => setQuery({ [key]: e.target.value || undefined })}>
        <option value="">All</option>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </div>
  );
  const text = (key: keyof ReportFilters, name: string, placeholder: string) => (
    <div>
      <label className={label} htmlFor={`f-${key}`}>{name}</label>
      <input
        id={`f-${key}`} className={`${field} w-44`} placeholder={placeholder} defaultValue={filters[key] ?? ""}
        onBlur={(e) => { const v = e.target.value.trim(); if (v !== (filters[key] ?? "")) setQuery({ [key]: v || undefined }); }}
        onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
      />
    </div>
  );

  return (
    <section aria-label="Report filters" className="mb-6 rounded-xl border border-navy/10 bg-white p-4 dark:border-slate-700 dark:bg-slate-800 sm:p-5">
      <div className="flex flex-wrap items-end gap-4">
        <div>
          <label className={label} htmlFor="f-preset">Dates</label>
          <select id="f-preset" className={field} value={preset} onChange={(e) => setQuery({ preset: e.target.value === "last30" ? undefined : e.target.value, ...(e.target.value !== "custom" ? { from: undefined, to: undefined } : {}) })}>
            {PRESETS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
          </select>
        </div>
        {custom && (
          <>
            <div>
              <label className={label} htmlFor="f-from">From</label>
              <input id="f-from" type="date" className={field} value={meta?.range.from ?? ""} onChange={(e) => e.target.value && setQuery({ from: e.target.value })} />
            </div>
            <div>
              <label className={label} htmlFor="f-to">To</label>
              <input id="f-to" type="date" className={field} value={meta?.range.to ?? ""} onChange={(e) => e.target.value && setQuery({ to: e.target.value })} />
            </div>
          </>
        )}
        {show.compare && (
          <div>
            <label className={label} htmlFor="f-compare">Compare with</label>
            <select id="f-compare" className={field} value={compare} onChange={(e) => setQuery({ compare: e.target.value === "previous" ? undefined : e.target.value })}>
              <option value="previous">Previous period</option>
              <option value="year">Same dates last year</option>
              <option value="none">No comparison</option>
            </select>
          </div>
        )}
        {show.filters && (
          <>
            {select("channel", FILTER_LABELS.channel, CHANNELS.map((c) => ({ value: c, label: CHANNEL_LABELS[c] })))}
            {select("device", FILTER_LABELS.device, DEVICES.map((d) => ({ value: d, label: DEVICE_LABELS[d] })))}
            {select("visitor", FILTER_LABELS.visitor, VISITOR_TYPES.map((v) => ({ value: v, label: VISITOR_LABELS[v] })))}
            {select("auth", FILTER_LABELS.auth, AUTH_STATES.map((a) => ({ value: a, label: AUTH_LABELS[a] })))}
            {select("region", FILTER_LABELS.region, US_STATES.map((s) => ({ value: s, label: s })))}
            <button type="button" onClick={() => setMore((m) => !m)} aria-expanded={more} className="rounded-lg px-2 py-2 text-xs font-bold text-navy underline dark:text-sky-200">
              {more ? "Fewer filters" : "More filters"}
            </button>
          </>
        )}
      </div>
      {show.filters && more && (
        <div className="mt-4 flex flex-wrap items-end gap-4">
          {text("campaign", FILTER_LABELS.campaign, "for example spring-2027")}
          {text("source", FILTER_LABELS.source, "for example newsletter")}
          {text("landing", FILTER_LABELS.landing, "for example /join")}
        </div>
      )}
      <div className="mt-4 flex flex-wrap items-center gap-2 text-xs text-ink-soft dark:text-slate-300" aria-live="polite">
        {meta && (
          <span>
            Showing {formatRange(meta.range)}
            {meta.compareRange ? `, compared with ${formatRange(meta.compareRange)}` : ""}. Dates use {meta.timezone.replace(/_/g, " ")} time.
          </span>
        )}
        {active.map(([k, v]) => (
          <span key={k} className="inline-flex items-center gap-1 rounded-full bg-cream-panel px-2.5 py-1 font-semibold text-navy dark:bg-slate-700 dark:text-white">
            {FILTER_LABELS[k]}: {valueLabel(k, v)}
            <button type="button" onClick={() => setQuery({ [k]: undefined })} aria-label={`Remove ${FILTER_LABELS[k]} filter`} className="ml-1 rounded px-1 hover:bg-white/60 dark:hover:bg-slate-600">×</button>
          </span>
        ))}
        {(active.length > 0 || preset !== "last30" || compare !== "previous") && (
          <button type="button" onClick={reset} className="ml-1 font-bold text-navy underline dark:text-sky-200">Reset</button>
        )}
      </div>
    </section>
  );
}
