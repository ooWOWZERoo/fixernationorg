import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/router";
import { parseFilters, type ReportFilters } from "@/lib/analytics/filters";
import type { Compare, LocalRange, Preset } from "@/lib/analytics/ranges";

export interface ReportMeta {
  preset: Preset;
  range: LocalRange;
  compare: Compare;
  compareRange: LocalRange | null;
  filters: ReportFilters;
  timezone: string;
}

export type ReportState<T> =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; meta: ReportMeta; report: T; refreshing: boolean };

/** The dates, comparison and filters live in the address bar, so a report can be shared or bookmarked. */
export function useReport<T>(type: "overview" | "acquisition" | "pages" | "audience" | "funnels" | "campaigns" | "engagement" | "growth") {
  const router = useRouter();
  const [state, setState] = useState<ReportState<T>>({ status: "loading" });
  const seq = useRef(0);

  const queryString = useMemo(() => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(router.query)) if (typeof v === "string") p.set(k, v);
    return p.toString();
  }, [router.query]);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    setState((s) => (s.status === "ready" ? { ...s, refreshing: true } : { status: "loading" }));
    try {
      const r = await fetch(`/api/admin/insights/report?type=${type}${queryString ? "&" + queryString : ""}`, { cache: "no-store" });
      const j = await r.json();
      if (mine !== seq.current) return;
      if (!r.ok) setState({ status: "error", message: j.error ?? "This report could not be loaded." });
      else setState({ status: "ready", meta: j.meta, report: j.report as T, refreshing: false });
    } catch {
      if (mine === seq.current) setState({ status: "error", message: "This report could not be loaded. Check your connection and try again." });
    }
  }, [type, queryString]);

  useEffect(() => {
    if (router.isReady) void load();
  }, [router.isReady, load]);

  const setQuery = useCallback(
    (patch: Record<string, string | undefined>) => {
      const next: Record<string, string> = {};
      for (const [k, v] of Object.entries(router.query)) if (typeof v === "string") next[k] = v;
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined || v === "") delete next[k];
        else next[k] = v;
      }
      void router.replace({ pathname: router.pathname, query: next }, undefined, { shallow: true });
    },
    [router],
  );

  const reset = useCallback(() => void router.replace({ pathname: router.pathname }, undefined, { shallow: true }), [router]);

  const filters = useMemo(() => parseFilters(router.query), [router.query]);
  const exportHref = useCallback(
    (table: string) => `/api/admin/insights/export?type=${type}&table=${table}${queryString ? "&" + queryString : ""}`,
    [type, queryString],
  );

  return { state, reload: load, setQuery, reset, filters, exportHref, query: router.query };
}
