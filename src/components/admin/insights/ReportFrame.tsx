import Link from "next/link";
import type { ReactNode } from "react";
import { FilterBar } from "./FilterBar";
import { InsightsHeader } from "./InsightsTabBar";
import type { ReportMeta, ReportState } from "./useReport";
import type { ReportFilters } from "@/lib/analytics/filters";
import type { RangeInfo } from "@/lib/analytics/reports";

interface Props<T> {
  title: string;
  intro: string;
  state: ReportState<T>;
  reload: () => void;
  query: Record<string, string | string[] | undefined>;
  filters: ReportFilters;
  setQuery: (patch: Record<string, string | undefined>) => void;
  reset: () => void;
  show?: { compare?: boolean; filters?: boolean };
  /** Report-level availability, so "nothing collected" is explained, not drawn as zeros. */
  info?: (r: T) => RangeInfo;
  notes?: (r: T) => string[];
  children: (report: T, meta: ReportMeta) => ReactNode;
}

/** The common frame: header, filters, loading, errors, and the "no data yet" explanation. */
export function ReportFrame<T>({ title, intro, state, reload, query, filters, setQuery, reset, show, info, notes, children }: Props<T>) {
  const meta = state.status === "ready" ? state.meta : null;
  const none = state.status === "ready" && info && info(state.report).availability === "none";
  return (
    <div className="w-full">
      <InsightsHeader title={title} intro={intro} />
      <FilterBar meta={meta} query={query} filters={filters} setQuery={setQuery} reset={reset} show={show} />

      {state.status === "loading" && <p role="status" className="py-10 text-center text-sm text-ink-soft dark:text-slate-300">Loading this report...</p>}

      {state.status === "error" && (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-5 text-sm text-red-900 dark:border-red-900 dark:bg-red-950 dark:text-red-100">
          <p>{state.message}</p>
          <button type="button" onClick={reload} className="mt-3 rounded-lg border border-red-300 px-3 py-1.5 text-xs font-bold hover:bg-red-100 dark:border-red-700 dark:hover:bg-red-900">Try again</button>
        </div>
      )}

      {state.status === "ready" && (
        <div className={state.refreshing ? "opacity-60 transition-opacity" : "transition-opacity"} aria-busy={state.refreshing}>
          {none && info && (
            <div role="status" className="mb-6 rounded-xl border border-amber/40 bg-amber/10 p-5 text-sm text-navy dark:text-white">
              <p className="font-semibold">There is no data to show for this period.</p>
              <p className="mt-1">{info(state.report).note ?? "Nothing has been collected for these dates."} A blank here means we have nothing recorded, not that nobody visited.</p>
              <Link href="/admin/insights/settings" className="mt-2 inline-block font-bold underline">Check Analytics Settings</Link>
            </div>
          )}
          {children(state.report, state.meta)}
          {notes && notes(state.report).length > 0 && (
            <ul className="mt-6 space-y-1 text-xs leading-relaxed text-ink-soft dark:text-slate-300">
              {notes(state.report).map((n) => <li key={n}>{n}</li>)}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

export function Section({ title, children, id }: { title: string; children: ReactNode; id?: string }) {
  return (
    <section id={id} className="mt-8" aria-labelledby={`${id ?? title}-h`}>
      <h2 id={`${id ?? title}-h`} className="mb-3 font-display text-2xl font-normal text-navy dark:text-white">{title}</h2>
      {children}
    </section>
  );
}

export function Panel({ title, description, children, action }: { title: string; description?: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="rounded-xl border border-navy/10 bg-white p-5 dark:border-slate-700 dark:bg-slate-800">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-display text-xl font-normal text-navy dark:text-white">{title}</h2>
          {description && <p className="mt-1 max-w-2xl text-xs text-ink-soft dark:text-slate-300">{description}</p>}
        </div>
        {action}
      </div>
      <div className="mt-4">{children}</div>
    </section>
  );
}
