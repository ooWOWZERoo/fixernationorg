import { useMemo, useState } from "react";

export interface Column<T> {
  key: string;
  label: string;
  align?: "left" | "right";
  /** What to show. Defaults to the raw value. */
  render?: (row: T) => React.ReactNode;
  /** What to sort and search by. Defaults to the raw value. */
  value?: (row: T) => string | number | null;
  help?: string;
}

interface Props<T> {
  title: string;
  description?: string;
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T, i: number) => string;
  exportHref?: string;
  empty: string;
  pageSize?: number;
  searchable?: boolean;
}

/** Sort, search and page through a table, with the numbers kept as numbers. */
export function DataTable<T>({ title, description, columns, rows, rowKey, exportHref, empty, pageSize = 10, searchable = true }: Props<T>) {
  const [sort, setSort] = useState<{ key: string; dir: "asc" | "desc" } | null>(null);
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(pageSize);

  const val = (c: Column<T>, r: T) => (c.value ? c.value(r) : ((r as Record<string, unknown>)[c.key] as string | number | null));

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    let out = needle ? rows.filter((r) => columns.some((c) => String(val(c, r) ?? "").toLowerCase().includes(needle))) : rows;
    if (sort) {
      const c = columns.find((x) => x.key === sort.key);
      if (c) {
        out = [...out].sort((a, b) => {
          const x = val(c, a);
          const y = val(c, b);
          if (x === y) return 0;
          if (x === null) return 1;
          if (y === null) return -1;
          const cmp = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y));
          return sort.dir === "asc" ? cmp : -cmp;
        });
      }
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, q, sort, columns]);

  const pages = Math.max(1, Math.ceil(shown.length / size));
  const cur = Math.min(page, pages);
  const slice = shown.slice((cur - 1) * size, cur * size);

  const toggle = (key: string) => {
    setSort((s) => (s?.key === key ? (s.dir === "desc" ? { key, dir: "asc" } : null) : { key, dir: "desc" }));
    setPage(1);
  };

  return (
    <section className="rounded-xl border border-navy/10 bg-white p-5 dark:border-slate-700 dark:bg-slate-800">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-display text-xl font-normal text-navy dark:text-white">{title}</h2>
          {description && <p className="mt-1 max-w-2xl text-xs text-ink-soft dark:text-slate-300">{description}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {searchable && rows.length > 5 && (
            <>
              <label className="sr-only" htmlFor={`s-${title}`}>Search {title}</label>
              <input id={`s-${title}`} value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} placeholder="Search" className="w-36 rounded-lg border border-navy/15 px-3 py-1.5 text-sm dark:border-slate-600 dark:bg-slate-900" />
            </>
          )}
          {exportHref && rows.length > 0 && (
            <a href={exportHref} className="rounded-lg border border-navy/15 px-3 py-1.5 text-xs font-bold text-navy no-underline hover:bg-cream-panel dark:border-slate-600 dark:text-sky-200 dark:hover:bg-slate-700">Download CSV</a>
          )}
        </div>
      </div>

      {rows.length === 0 ? (
        <p className="mt-4 text-sm text-ink-soft dark:text-slate-300">{empty}</p>
      ) : (
        <>
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[480px] text-left text-sm">
              <caption className="sr-only">{title}</caption>
              <thead className="border-b border-navy/10 text-xs uppercase tracking-wide text-ink-soft dark:border-slate-700 dark:text-slate-300">
                <tr>
                  {columns.map((c) => (
                    <th key={c.key} scope="col" aria-sort={sort?.key === c.key ? (sort.dir === "asc" ? "ascending" : "descending") : "none"} className={`px-3 py-2 ${c.align === "right" ? "text-right" : ""}`} title={c.help}>
                      <button type="button" onClick={() => toggle(c.key)} className="font-bold uppercase tracking-wide hover:text-navy dark:hover:text-white">
                        {c.label}{sort?.key === c.key ? (sort.dir === "asc" ? " ▲" : " ▼") : ""}
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {slice.map((r, i) => (
                  <tr key={rowKey(r, i)} className="border-b border-navy/5 dark:border-slate-700">
                    {columns.map((c) => (
                      <td key={c.key} className={`px-3 py-2 ${c.align === "right" ? "text-right tabular-nums" : ""} text-navy dark:text-white`}>
                        {c.render ? c.render(r) : String(val(c, r) ?? "")}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            {shown.length === 0 && <p className="py-4 text-center text-sm text-ink-soft dark:text-slate-300">Nothing matches that search.</p>}
          </div>
          {shown.length > 0 && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-xs text-ink-soft dark:text-slate-300">
              <span>Showing {(cur - 1) * size + 1} to {Math.min(cur * size, shown.length)} of {shown.length}</span>
              <div className="flex items-center gap-2">
                <label htmlFor={`z-${title}`} className="sr-only">Rows per page</label>
                <select id={`z-${title}`} value={size} onChange={(e) => { setSize(Number(e.target.value)); setPage(1); }} className="rounded border border-navy/15 px-2 py-1 dark:border-slate-600 dark:bg-slate-900">
                  {[10, 25, 50, 100].map((n) => <option key={n} value={n}>{n} per page</option>)}
                </select>
                <button type="button" disabled={cur <= 1} onClick={() => setPage(cur - 1)} className="rounded border border-navy/15 px-2 py-1 font-bold disabled:opacity-40 dark:border-slate-600">Previous</button>
                <span>Page {cur} of {pages}</span>
                <button type="button" disabled={cur >= pages} onClick={() => setPage(cur + 1)} className="rounded border border-navy/15 px-2 py-1 font-bold disabled:opacity-40 dark:border-slate-600">Next</button>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
