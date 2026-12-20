import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useRouter } from "next/router";
import {
  rankPalette,
  isSearchableQuery,
  pushRecent,
  toggleFavorite,
  parseStringList,
  parseRecentList,
  type PagePick,
  type RecordPick,
  type RecentEntry,
  type PaletteItem,
} from "@/lib/command-search";

const PINS_KEY = "fn_admin_cmd_pins";
const RECENT_KEY = "fn_admin_cmd_recent";
const DEBOUNCE_MS = 250;

type Props = { pages: PagePick[]; open: boolean; onClose: () => void };
type Status = "idle" | "loading" | "error" | "done";

const SECTION_ORDER = ["Pinned", "Recent", "Pages", "Records"] as const;

export function CommandPalette({ pages, open, onClose }: Props) {
  const router = useRouter();
  const uid = useId();
  const listId = `${uid}-list`;
  const titleId = `${uid}-title`;
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);

  const [query, setQuery] = useState("");
  const [records, setRecords] = useState<RecordPick[]>([]);
  const [status, setStatus] = useState<Status>("idle");
  const [active, setActive] = useState(0);
  const [pins, setPins] = useState<string[]>([]);
  const [recent, setRecent] = useState<RecentEntry[]>([]);

  const loadStored = useCallback(() => {
    setPins(parseStringList(window.localStorage.getItem(PINS_KEY)));
    setRecent(parseRecentList(window.localStorage.getItem(RECENT_KEY)));
  }, []);

  const saveRecent = useCallback((entry: RecentEntry) => {
    const next = pushRecent(parseRecentList(window.localStorage.getItem(RECENT_KEY)), entry);
    window.localStorage.setItem(RECENT_KEY, JSON.stringify(next));
    setRecent(next);
  }, []);

  // Remember admin pages as they are opened, from any route.
  useEffect(() => {
    const path = router.pathname;
    const match = pages
      .filter((p) => path === p.href || path.startsWith(p.href + "/"))
      .sort((a, b) => b.href.length - a.href.length)[0];
    if (match) saveRecent({ href: match.href, label: match.label });
  }, [router.pathname, pages, saveRecent]);

  // Open: remember where focus was, reset, load saved lists.
  useEffect(() => {
    if (!open) return;
    returnFocusRef.current = document.activeElement as HTMLElement | null;
    setQuery("");
    setRecords([]);
    setStatus("idle");
    setActive(0);
    loadStored();
    const t = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => {
      window.clearTimeout(t);
      returnFocusRef.current?.focus?.();
    };
  }, [open, loadStored]);

  // Debounced record search. Stale answers are dropped.
  useEffect(() => {
    if (!open) return;
    if (!isSearchableQuery(query)) {
      setRecords([]);
      setStatus("idle");
      return;
    }
    setStatus("loading");
    const ctrl = new AbortController();
    const t = window.setTimeout(async () => {
      try {
        const res = await fetch(`/api/admin/command-search?q=${encodeURIComponent(query.trim())}`, {
          signal: ctrl.signal,
          credentials: "same-origin",
        });
        if (!res.ok) throw new Error("bad status");
        const data = (await res.json()) as { results: RecordPick[] };
        setRecords(Array.isArray(data.results) ? data.results : []);
        setStatus("done");
      } catch (e) {
        if ((e as Error).name === "AbortError") return;
        setRecords([]);
        setStatus("error");
      }
    }, DEBOUNCE_MS);
    return () => {
      window.clearTimeout(t);
      ctrl.abort();
    };
  }, [query, open]);

  const items = useMemo(
    () => rankPalette({ pages, query, favorites: pins, recent, records }),
    [pages, query, pins, recent, records]
  );

  useEffect(() => {
    setActive((a) => Math.min(a, Math.max(items.length - 1, 0)));
  }, [items.length]);

  useEffect(() => {
    if (!open) return;
    document.getElementById(`${uid}-opt-${active}`)?.scrollIntoView?.({ block: "nearest" });
  }, [active, open, uid]);

  const choose = (item: PaletteItem) => {
    if (!item.isPage) {
      saveRecent({ href: item.href, label: item.label, subtitle: item.secondary });
    }
    onClose();
    void router.push(item.href);
  };

  const togglePin = (item: PaletteItem | undefined) => {
    if (!item || !item.isPage) return;
    const next = toggleFavorite(parseStringList(window.localStorage.getItem(PINS_KEY)), item.href);
    window.localStorage.setItem(PINS_KEY, JSON.stringify(next));
    setPins(next);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      if (items.length) setActive((a) => (a + 1) % items.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (items.length) setActive((a) => (a - 1 + items.length) % items.length);
    } else if (e.key === "Home" && e.target === inputRef.current && e.ctrlKey) {
      e.preventDefault();
      setActive(0);
    } else if (e.key === "Enter" && e.target === inputRef.current) {
      e.preventDefault();
      const item = items[active];
      if (!item) return;
      if (e.shiftKey) togglePin(item);
      else choose(item);
    } else if (e.key === "Tab") {
      // Keep Tab inside the dialog.
      const nodes = dialogRef.current?.querySelectorAll<HTMLElement>("input, button:not([disabled])");
      if (!nodes || nodes.length === 0) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };

  if (!open) return null;

  const activeItem = items[active];
  const searchable = isSearchableQuery(query);
  const announce =
    status === "loading"
      ? "Searching"
      : status === "error"
        ? "Search is not available right now"
        : query.trim() && !searchable
          ? "Type at least 2 letters"
          : `${items.length} ${items.length === 1 ? "result" : "results"}`;

  let message = "";
  if (status === "error") message = "Record search is not available right now. Pages still work. Try again in a moment.";
  else if (query.trim() && !searchable) message = "Type at least 2 letters to look up people, products and other records.";
  else if (searchable && status === "loading" && items.length === 0) message = "Searching.";
  else if (searchable && items.length === 0) message = "Nothing matches that. Try another word.";

  let optionIndex = -1;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center px-4 pt-[12vh]">
      <div className="absolute inset-0 bg-black/60" onClick={onClose} aria-hidden="true" />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={onKeyDown}
        className="relative flex max-h-[70vh] w-full max-w-xl flex-col overflow-hidden rounded-xl bg-white text-slate-900 shadow-2xl ring-1 ring-slate-300 dark:bg-slate-800 dark:text-slate-100 dark:ring-slate-600"
      >
        <h2 id={titleId} className="sr-only">
          Search the admin
        </h2>
        <div className="flex items-center gap-2 border-b border-slate-200 px-4 dark:border-slate-600">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" className="shrink-0 text-slate-600 dark:text-slate-300">
            <circle cx="7" cy="7" r="5" stroke="currentColor" strokeWidth="1.75" />
            <path d="M11 11l3.5 3.5" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
          </svg>
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={activeItem ? `${uid}-opt-${active}` : undefined}
            aria-label="Search pages and records"
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            placeholder="Search pages, people, products and more"
            className="h-12 w-full bg-transparent text-sm text-slate-900 placeholder:text-slate-500 focus:outline-none dark:text-slate-100 dark:placeholder:text-slate-400"
          />
        </div>

        <div id={listId} role="listbox" aria-label="Results" className="min-h-0 flex-1 overflow-y-auto p-2">
          {SECTION_ORDER.map((section) => {
            const group = items.filter((i) => i.section === section);
            if (group.length === 0) return null;
            const headId = `${uid}-h-${section}`;
            return (
              <div key={section} role="group" aria-labelledby={headId} className="mb-1">
                <div id={headId} className="px-2 pb-1 pt-2 text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-400">
                  {section}
                </div>
                {group.map((item) => {
                  optionIndex += 1;
                  const idx = optionIndex;
                  const isActive = idx === active;
                  return (
                    <div
                      key={item.key}
                      id={`${uid}-opt-${idx}`}
                      role="option"
                      aria-selected={isActive}
                      onMouseMove={() => setActive(idx)}
                      onClick={() => choose(item)}
                      className={[
                        "flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm",
                        isActive
                          ? "bg-sky-100 text-slate-900 dark:bg-slate-700 dark:text-white"
                          : "text-slate-900 dark:text-slate-100",
                      ].join(" ")}
                    >
                      <span className="min-w-0 flex-1 truncate font-semibold">{item.label}</span>
                      {item.pinned && (
                        <span className="text-amber-800 dark:text-amber-300" aria-label="Pinned">
                          ★
                        </span>
                      )}
                      <span
                        className={[
                          "max-w-[45%] shrink-0 truncate text-xs",
                          isActive ? "text-slate-700 dark:text-slate-200" : "text-slate-600 dark:text-slate-300",
                        ].join(" ")}
                      >
                        {item.secondary}
                      </span>
                    </div>
                  );
                })}
              </div>
            );
          })}
          {message && <p className="px-3 py-6 text-center text-sm text-slate-600 dark:text-slate-300">{message}</p>}
        </div>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-slate-200 bg-slate-50 px-4 py-2 text-xs text-slate-600 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-300">
          <span>Up and down to move, Enter to open, Esc to close.</span>
          <button
            type="button"
            disabled={!activeItem || !activeItem.isPage}
            onClick={() => {
              togglePin(activeItem);
              inputRef.current?.focus();
            }}
            className="rounded-md px-2 py-1 font-semibold text-sky-800 underline hover:bg-slate-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-700 disabled:text-slate-600 disabled:no-underline dark:text-sky-300 dark:hover:bg-slate-700 dark:focus-visible:ring-sky-300 dark:disabled:text-slate-400"
          >
            {activeItem?.pinned ? "Unpin page (Shift+Enter)" : "Pin page (Shift+Enter)"}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="ml-auto rounded-md px-2 py-1 font-semibold text-slate-800 hover:bg-slate-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-700 dark:text-slate-100 dark:hover:bg-slate-700 dark:focus-visible:ring-sky-300"
          >
            Close
          </button>
        </div>

        <div className="sr-only" role="status" aria-live="polite">
          {announce}
        </div>
      </div>
    </div>
  );
}
