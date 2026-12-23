import type { SeriesPoint } from "@/lib/analytics/reports";

type Key = "sessions" | "visitors" | "pageViews" | "engagedSessions";

/**
 * A simple line chart for daily numbers. Days with no data (null) leave a gap,
 * so "not collected" never looks like "zero". The comparison period is drawn
 * dashed, lined up by day number. A table of the same numbers sits underneath
 * for anyone who cannot see the chart.
 */
export function LineChart({ series, compare, metric, label }: { series: SeriesPoint[]; compare: SeriesPoint[] | null; metric: Key; label: string }) {
  const W = 720;
  const H = 220;
  const pad = { l: 40, r: 12, t: 12, b: 28 };
  const vals = [...series, ...(compare ?? [])].map((p) => p[metric]).filter((v): v is number => v !== null);
  const max = Math.max(1, ...vals);
  const n = Math.max(series.length, 1);
  const x = (i: number) => pad.l + (n === 1 ? (W - pad.l - pad.r) / 2 : (i / (n - 1)) * (W - pad.l - pad.r));
  const y = (v: number) => pad.t + (1 - v / max) * (H - pad.t - pad.b);

  const path = (pts: SeriesPoint[]) => {
    let d = "";
    let pen = false;
    pts.forEach((p, i) => {
      const v = p[metric];
      if (v === null) { pen = false; return; }
      d += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)} `;
      pen = true;
    });
    return d.trim();
  };

  const have = series.some((p) => p[metric] !== null);
  const total = series.reduce((s, p) => s + (p[metric] ?? 0), 0);
  const summary = !have
    ? `${label}: no data was collected in this period.`
    : `${label}: ${total.toLocaleString("en-US")} in total over ${series.length} days, with a high of ${Math.max(...series.map((p) => p[metric] ?? 0)).toLocaleString("en-US")} in a single day.`;
  const ticks = [0, 0.5, 1].map((f) => Math.round(max * f));
  const labelEvery = Math.max(1, Math.ceil(series.length / 6));

  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={summary} className="h-auto w-full">
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} className="stroke-navy/10 dark:stroke-slate-600" strokeWidth={1} />
            <text x={pad.l - 6} y={y(t) + 4} textAnchor="end" className="fill-ink-soft text-[10px] dark:fill-slate-300">{t.toLocaleString("en-US")}</text>
          </g>
        ))}
        {series.map((p, i) => i % labelEvery === 0 && (
          <text key={p.day} x={x(i)} y={H - 8} textAnchor="middle" className="fill-ink-soft text-[10px] dark:fill-slate-300">{p.day.slice(5)}</text>
        ))}
        {compare && path(compare) && <path d={path(compare)} fill="none" strokeWidth={2} strokeDasharray="5 4" className="stroke-slate-400 dark:stroke-slate-400" />}
        {path(series) && <path d={path(series)} fill="none" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" className="stroke-forest dark:stroke-amber" />}
        {series.map((p, i) => p[metric] !== null && (
          <circle key={p.day} cx={x(i)} cy={y(p[metric] as number)} r={series.length > 45 ? 0 : 3} className="fill-forest dark:fill-amber">
            <title>{`${p.day}: ${(p[metric] as number).toLocaleString("en-US")}`}</title>
          </circle>
        ))}
      </svg>
      <div className="mt-2 flex flex-wrap items-center gap-4 text-xs text-ink-soft dark:text-slate-300">
        <span className="inline-flex items-center gap-1.5"><span className="inline-block h-0.5 w-5 bg-forest dark:bg-amber" aria-hidden="true" />This period</span>
        {compare && <span className="inline-flex items-center gap-1.5"><span className="inline-block w-5 border-t-2 border-dashed border-slate-400" aria-hidden="true" />Comparison period</span>}
        {series.some((p) => p[metric] === null) && have && <span>Gaps are days before data was collected.</span>}
      </div>
      <details className="mt-3">
        <summary className="cursor-pointer text-xs font-bold text-navy dark:text-sky-200">View as a table</summary>
        <div className="mt-2 max-h-64 overflow-auto">
          <table className="w-full text-left text-xs">
            <caption className="sr-only">{label} by day</caption>
            <thead><tr><th scope="col" className="py-1 pr-4">Day</th><th scope="col" className="py-1 pr-4">{label}</th>{compare && <th scope="col" className="py-1">Comparison period</th>}</tr></thead>
            <tbody>
              {series.map((p, i) => (
                <tr key={p.day} className="border-t border-navy/10 dark:border-slate-700">
                  <td className="py-1 pr-4">{p.day}</td>
                  <td className="py-1 pr-4">{p[metric] === null ? "No data" : (p[metric] as number).toLocaleString("en-US")}</td>
                  {compare && <td className="py-1">{compare[i] ? (compare[i][metric] === null ? "No data" : (compare[i][metric] as number).toLocaleString("en-US")) : ""}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
