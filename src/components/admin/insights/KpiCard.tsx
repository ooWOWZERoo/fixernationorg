import { useState } from "react";
import { formatValue, type KpiDef } from "@/lib/analytics/labels";
import type { Kpi } from "@/lib/analytics/reports";

/** A number, how it moved, and what it means. Not available is never drawn as zero. */
export function KpiCard({ def, kpi, comparing, hint }: { def: KpiDef; kpi: Kpi; comparing: boolean; hint?: string }) {
  const [open, setOpen] = useState(false);
  const { current, previous, changePct, changeAbs } = kpi;
  const unavailable = current.state === "unavailable";

  let trend: { text: string; tone: string; icon: string } | null = null;
  if (comparing && !unavailable) {
    if (!previous || previous.state === "unavailable") trend = { text: "No comparison data for that period", tone: "text-ink-soft dark:text-slate-300", icon: "○" };
    else if (changePct === null) {
      trend = changeAbs === 0 || changeAbs === null
        ? { text: "No change", tone: "text-ink-soft dark:text-slate-300", icon: "–" }
        : { text: `New activity (none in the comparison period)`, tone: "text-ink-soft dark:text-slate-300", icon: "▲" };
    } else {
      const up = changePct > 0;
      const flat = Math.abs(changePct) < 0.05;
      const good = def.better === "none" || flat ? null : (up && def.better === "up") || (!up && def.better === "down");
      trend = {
        text: flat ? "No change" : `${up ? "Up" : "Down"} ${Math.abs(changePct).toFixed(1)}%`,
        tone: good === null ? "text-ink-soft dark:text-slate-300" : good ? "text-green-800 dark:text-green-300" : "text-red-800 dark:text-red-300",
        icon: flat ? "–" : up ? "▲" : "▼",
      };
    }
  }

  return (
    <div className="rounded-xl border border-navy/10 bg-white p-5 dark:border-slate-700 dark:bg-slate-800">
      <div className="flex items-start justify-between gap-2">
        <p className="text-xs font-bold uppercase tracking-wide text-ink-soft dark:text-slate-300">{def.label}</p>
        <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-label={`What does ${def.label} mean?`} className="h-6 w-6 shrink-0 rounded-full border border-navy/20 text-xs font-bold text-navy hover:bg-cream-panel dark:border-slate-500 dark:text-sky-200 dark:hover:bg-slate-700">?</button>
      </div>
      <p className={`mt-2 font-display ${unavailable ? "text-2xl text-ink-soft dark:text-slate-300" : "text-4xl text-navy dark:text-white"}`}>
        {formatValue(current.value, def.format)}
      </p>
      {unavailable && <p className="mt-1 text-xs text-ink-soft dark:text-slate-300">{hint ?? "Nothing to show for this period yet."}</p>}
      {trend && (
        <p className={`mt-2 text-xs font-semibold ${trend.tone}`}>
          <span aria-hidden="true">{trend.icon} </span>{trend.text}
          {previous && previous.value !== null && <span className="font-normal text-ink-soft dark:text-slate-300"> (was {formatValue(previous.value, def.format)})</span>}
        </p>
      )}
      {open && <p className="mt-3 rounded-lg bg-cream-panel p-3 text-xs leading-relaxed text-navy dark:bg-slate-700 dark:text-slate-100">{def.description}</p>}
    </div>
  );
}
