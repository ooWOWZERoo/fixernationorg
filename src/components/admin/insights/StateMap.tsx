import { useMemo, useRef, useState } from "react";
import { bandForCount, buildDensityBands, EMPTY_BAND } from "@/lib/affiliate-map";
import { US_MAP_VIEWBOX, US_STATE_SHAPES } from "@/lib/us-state-paths";

interface Props {
  /** Count per state abbreviation. States left out have nothing to show. */
  values: Record<string, number>;
  /** "visitors", "visits" ... used in labels. */
  noun: string;
  /** Why a state with no number is blank. */
  emptyReason: string;
  selected: string | null;
  onSelect: (abbr: string | null) => void;
}

/**
 * U.S. map shaded by a count. It reuses the same state outlines and the same
 * data-driven shading bands as the affiliate coverage map on the dashboard.
 * Every state is reachable by keyboard and by the dropdown, and every shade has
 * its numeric range written in the legend.
 */
export function StateMap({ values, noun, emptyReason, selected, onSelect }: Props) {
  const [hover, setHover] = useState<string | null>(null);
  const selectRef = useRef<HTMLSelectElement>(null);

  const view = useMemo(() => {
    const occupied = US_STATE_SHAPES.map((s) => values[s.abbr] ?? 0).filter((n) => n > 0);
    const bands = buildDensityBands(occupied);
    const states = US_STATE_SHAPES.map((s) => {
      const count = values[s.abbr] ?? 0;
      const band = bandForCount(bands, count);
      return { ...s, count, band, fill: band?.fill ?? EMPTY_BAND.fill, stroke: band?.stroke ?? EMPTY_BAND.stroke };
    });
    return { bands, states, by: new Map(states.map((s) => [s.abbr, s])) };
  }, [values]);

  const h = hover ? view.by.get(hover) : undefined;
  const text = (s: { name: string; count: number }) => (s.count > 0 ? `${s.name}: ${s.count.toLocaleString("en-US")} ${noun}` : `${s.name}: ${emptyReason}`);

  return (
    <div>
      <div className="mb-3 max-w-xs">
        <label htmlFor="map-state" className="mb-1 block text-xs font-bold uppercase tracking-wide text-ink-soft dark:text-slate-300">Jump to a state</label>
        <select id="map-state" ref={selectRef} value={selected ?? ""} onChange={(e) => onSelect(e.target.value || null)} className="w-full rounded-lg border border-navy/15 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-900">
          <option value="">Pick a state</option>
          {view.states.map((s) => <option key={s.abbr} value={s.abbr}>{s.count > 0 ? `${s.name} (${s.count.toLocaleString("en-US")})` : `${s.name} (none shown)`}</option>)}
        </select>
      </div>
      <div className="relative">
        <svg viewBox={`0 0 ${US_MAP_VIEWBOX.width} ${US_MAP_VIEWBOX.height}`} className="h-auto w-full" aria-label={`U.S. map of ${noun} by state. Select a state to see its details.`}>
          {view.states.map((s) => (
            <path
              key={s.abbr} d={s.d} role="button" tabIndex={0} aria-pressed={s.abbr === selected} aria-label={text(s)}
              fill={s.fill} stroke={s.abbr === selected ? "#0f172a" : s.stroke} strokeWidth={s.abbr === selected ? 2 : 0.75}
              className="cursor-pointer outline-none transition-opacity hover:opacity-80 focus-visible:opacity-80"
              onMouseEnter={() => setHover(s.abbr)} onMouseLeave={() => setHover((c) => (c === s.abbr ? null : c))}
              onFocus={() => setHover(s.abbr)} onBlur={() => setHover((c) => (c === s.abbr ? null : c))}
              onClick={() => onSelect(s.abbr === selected ? null : s.abbr)}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(s.abbr === selected ? null : s.abbr); } }}
            />
          ))}
        </svg>
        <p className="pointer-events-none absolute left-2 top-2 min-h-[1.5rem] rounded bg-white/90 px-2 py-1 text-xs font-semibold text-navy shadow dark:bg-slate-900/90 dark:text-white" aria-hidden="true" style={{ visibility: h ? "visible" : "hidden" }}>
          {h ? text(h) : ""}
        </p>
      </div>
      <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-2 text-xs text-ink-soft dark:text-slate-300" aria-label="Map key">
        <li className="inline-flex items-center gap-1.5"><span className="inline-block h-3 w-5 rounded-sm border" style={{ background: EMPTY_BAND.fill, borderColor: EMPTY_BAND.stroke }} aria-hidden="true" />None shown</li>
        {view.bands.map((b) => (
          <li key={b.label} className="inline-flex items-center gap-1.5"><span className="inline-block h-3 w-5 rounded-sm border" style={{ background: b.fill, borderColor: b.stroke }} aria-hidden="true" />{b.label}: {b.rangeLabel}</li>
        ))}
      </ul>
    </div>
  );
}
