import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import type { MarketAdminBase } from "@/lib/market/admin-page";

export const inputCls =
  "w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy dark:border-slate-700 dark:focus:border-sky-400 dark:focus:ring-sky-400";
export const labelCls = "mb-1 block text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400";
export const primaryBtn =
  "rounded-lg bg-navy px-4 py-2 text-sm font-bold text-white hover:bg-navy-dark disabled:cursor-not-allowed disabled:opacity-50 dark:bg-sky-500 dark:text-slate-900 dark:hover:bg-sky-400";
export const quietBtn =
  "rounded-lg border border-slate-200 px-3 py-1.5 text-sm font-semibold text-navy hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-600 dark:text-sky-200 dark:hover:bg-slate-700";
export const dangerBtn =
  "rounded-lg bg-red-700 px-4 py-2 text-sm font-bold text-white hover:bg-red-800 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-red-600 dark:hover:bg-red-500";
export const cardCls = "rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-700 dark:bg-slate-800 sm:p-6";
export const thCls = "px-4 py-3 text-left text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400";
export const tdCls = "px-4 py-3 align-top";

export type ApiResult<T> = { ok: true; data: T } | { ok: false; error: string; status: number; code?: string };

/** Calls one of the market admin APIs. Never throws: a failed call comes back as { ok: false }. */
export async function apiRequest<T>(url: string, init?: { method?: string; body?: unknown }): Promise<ApiResult<T>> {
  try {
    const r = await fetch(url, {
      method: init?.method ?? "GET",
      headers: init?.body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      const error = typeof j.error === "string" ? j.error : r.status === 403 ? "You don't have permission to do that." : "That didn't work. Try again.";
      return { ok: false, error, status: r.status, code: typeof j.code === "string" ? j.code : undefined };
    }
    return { ok: true, data: j as T };
  } catch {
    return { ok: false, error: "Couldn't reach the server. Check your connection and try again.", status: 0 };
  }
}

export type LoadState<T> = { status: "loading" } | { status: "error"; error: string; code?: string; httpStatus: number } | { status: "ready"; data: T };

/** Loads a URL when it changes and keeps the last good data on screen while a reload runs. */
export function useApi<T>(url: string | null): { state: LoadState<T>; reload: () => void; refreshing: boolean } {
  const [state, setState] = useState<LoadState<T>>({ status: "loading" });
  const [refreshing, setRefreshing] = useState(false);
  const [tick, setTick] = useState(0);
  const latest = useRef(0);

  useEffect(() => {
    if (!url) return;
    const mine = ++latest.current;
    setRefreshing(true);
    apiRequest<T>(url).then((res) => {
      if (mine !== latest.current) return;
      setRefreshing(false);
      if (res.ok) setState({ status: "ready", data: res.data });
      else setState({ status: "error", error: res.error, code: res.code, httpStatus: res.status });
    });
  }, [url, tick]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { state, reload, refreshing };
}

export function MarketFlagBanner({ market }: { market: MarketAdminBase["market"] }) {
  const text = market.on
    ? "The marketplace is on. Visitors can see /market."
    : market.locked
      ? "The marketplace switch is on, but this is the production site and it's locked, so it stays hidden."
      : "The marketplace is off. Visitors can't see /market. You can still set everything up here.";
  const cls = market.on
    ? "border-green-200 bg-green-50 text-green-900 dark:border-green-800 dark:bg-green-950 dark:text-green-100"
    : market.locked
      ? "border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100"
      : "border-slate-200 bg-slate-50 text-slate-800 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100";
  return (
    <p role="status" data-testid="market-flag-banner" className={`mb-5 rounded-xl border px-4 py-3 text-sm font-semibold ${cls}`}>
      {text} <Link href="/admin/market" className="underline">Switches</Link>
    </p>
  );
}

const SUBNAV = [
  { href: "/admin/market/orders", label: "Orders" },
  { href: "/admin/market/cases", label: "Cases" },
  { href: "/admin/market/chargebacks", label: "Disputes" },
  { href: "/admin/market/payouts", label: "Payouts" },
  { href: "/admin/market/scorecards", label: "Scorecards" },
  { href: "/admin/market/overdue", label: "Overdue" },
  { href: "/admin/market/sellers", label: "Sellers" },
  { href: "/admin/market/moderation", label: "Listing review" },
  { href: "/admin/market/reports", label: "Reports" },
  { href: "/admin/market/reviews", label: "Reviews" },
  { href: "/admin/market/credentials", label: "Credentials" },
  { href: "/admin/market/categories", label: "Categories" },
  { href: "/admin/market/documents", label: "Agreements" },
  { href: "/admin/market/terms", label: "Commercial terms" },
  { href: "/admin/market/policy", label: "Policy" },
  { href: "/admin/market/ledger", label: "Ledger" },
  { href: "/admin/market/drills", label: "Launch drills" },
  { href: "/admin/market/launch-gate", label: "Launch gate" },
];

export function MarketHeader({ title, intro, current, actions }: { title: string; intro: string; current: string; actions?: React.ReactNode }) {
  return (
    <header className="mb-6">
      <nav aria-label="Marketplace sections" className="mb-3 flex flex-wrap gap-1 text-sm">
        <Link href="/admin/market" className="rounded-lg px-2.5 py-1 font-semibold text-slate-500 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-700">
          Marketplace
        </Link>
        {SUBNAV.map((s) => (
          <Link
            key={s.href}
            href={s.href}
            aria-current={s.href === current ? "page" : undefined}
            className={`rounded-lg px-2.5 py-1 font-semibold ${s.href === current ? "bg-navy text-white dark:bg-sky-500 dark:text-slate-900" : "text-slate-500 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-700"}`}
          >
            {s.label}
          </Link>
        ))}
      </nav>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-normal text-slate-900 dark:text-slate-100 sm:text-3xl">{title}</h1>
          <p className="mt-1 max-w-3xl text-sm text-slate-500 dark:text-slate-300">{intro}</p>
        </div>
        {actions}
      </div>
    </header>
  );
}

export function EmptyState({ title, children, action }: { title: string; children?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-dashed border-slate-300 bg-white px-6 py-14 text-center dark:border-slate-600 dark:bg-slate-800">
      <svg width="40" height="40" viewBox="0 0 40 40" fill="none" aria-hidden="true" className="mx-auto mb-3 text-slate-400 dark:text-slate-500">
        <rect x="6" y="9" width="28" height="22" rx="4" stroke="currentColor" strokeWidth="2" />
        <path d="M6 16h28" stroke="currentColor" strokeWidth="2" />
        <path d="M13 24h8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      </svg>
      <p className="text-sm font-bold text-slate-700 dark:text-slate-100">{title}</p>
      {children && <p className="mx-auto mt-1 max-w-md text-sm text-slate-500 dark:text-slate-300">{children}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-5 py-4 text-sm text-red-900 dark:border-red-800 dark:bg-red-950 dark:text-red-100">
      <p className="font-semibold">{message}</p>
      <button type="button" onClick={onRetry} className={`${quietBtn} mt-3`}>Try again</button>
    </div>
  );
}

export function SkeletonRows({ rows = 5, cols = 5 }: { rows?: number; cols?: number }) {
  return (
    <tbody aria-hidden="true">
      {Array.from({ length: rows }, (_, r) => (
        <tr key={r} className="border-t border-slate-100 dark:border-slate-700">
          {Array.from({ length: cols }, (_, c) => (
            <td key={c} className="px-4 py-4">
              <div className="h-3 w-full max-w-[9rem] rounded bg-slate-200 motion-safe:animate-pulse dark:bg-slate-700" />
            </td>
          ))}
        </tr>
      ))}
    </tbody>
  );
}

/** A plain-spoken reason a control is switched off. */
export function SuperAdminNote({ isSuper, what }: { isSuper: boolean; what: string }) {
  if (isSuper) return null;
  return (
    <p className="text-xs text-slate-500 dark:text-slate-300" data-testid="super-admin-note">
      Only a Super Admin can {what}. You can still look at everything here.
    </p>
  );
}

export function SimulatedBadge() {
  return (
    <span className="inline-flex items-center rounded-full bg-violet-100 px-2 py-0.5 text-xs font-bold uppercase tracking-wide text-violet-900 dark:bg-violet-900 dark:text-violet-100">
      Simulated
    </span>
  );
}

/** Marks a seller made to try the flow. Its numbers stay out of money reports. */
export function TestBadge() {
  return (
    <span data-testid="test-badge" className="inline-flex items-center rounded-full bg-sky-100 px-2 py-0.5 text-xs font-bold uppercase tracking-wide text-sky-900 dark:bg-sky-900 dark:text-sky-100">
      Test
    </span>
  );
}

export function DraftBadge() {
  return (
    <span
      data-testid="draft-badge"
      className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-bold text-amber-900 dark:bg-amber-900 dark:text-amber-100"
    >
      <span aria-hidden="true">◆</span> DRAFT, not counsel reviewed
    </span>
  );
}

/** A modal that names what is about to happen. Uses the browser dialog, which handles focus and Escape. */
export function ConfirmDialog({
  open,
  title,
  children,
  confirmLabel,
  tone = "primary",
  busy,
  error,
  confirmDisabled,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  children: React.ReactNode;
  confirmLabel: string;
  tone?: "primary" | "danger";
  busy?: boolean;
  error?: string | null;
  confirmDisabled?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    if (!open && el.open) el.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      aria-labelledby="confirm-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onCancel();
      }}
      className="w-[min(32rem,calc(100vw-2rem))] rounded-2xl border border-slate-200 bg-white p-0 text-slate-800 shadow-xl backdrop:bg-slate-900/60 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
    >
      {open && (
        <div className="p-6">
          <h2 id="confirm-title" className="font-display text-xl font-normal text-slate-900 dark:text-white">{title}</h2>
          <div className="mt-3 space-y-3 text-sm text-slate-600 dark:text-slate-200">{children}</div>
          {error && <p role="alert" className="mt-3 text-sm font-semibold text-red-700 dark:text-red-300">{error}</p>}
          <div className="mt-5 flex justify-end gap-2">
            <button type="button" onClick={onCancel} disabled={busy} className={quietBtn}>Cancel</button>
            <button type="button" onClick={onConfirm} disabled={busy || confirmDisabled} className={tone === "danger" ? dangerBtn : primaryBtn}>
              {busy ? "Working..." : confirmLabel}
            </button>
          </div>
        </div>
      )}
    </dialog>
  );
}

/** Finds one seller by name or web address. */
export function SellerPicker({ value, knownName, onPick }: { value: string | null; knownName?: string; onPick: (id: string) => void }) {
  const [q, setQ] = useState("");
  const [term, setTerm] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setTerm(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);
  const found = useApi<{ sellers: { id: string; displayName: string; slug: string }[] }>(term.length >= 2 ? "/api/admin/market/sellers?q=" + encodeURIComponent(term) : null);
  const picked = useApi<{ seller: { displayName: string } }>(value && !knownName ? "/api/admin/market/sellers/" + encodeURIComponent(value) : null);
  const name = knownName ?? (picked.state.status === "ready" ? picked.state.data.seller.displayName : null);

  return (
    <div>
      {value ? (
        <>
          <p className={labelCls}>Seller</p>
          <p className="flex items-center gap-2 text-sm">
            <span className="font-semibold" data-testid="picked-seller">{name ?? "Loading..."}</span>
            <button type="button" className={quietBtn} onClick={() => onPick("")}>Change<span className="sr-only"> seller</span></button>
          </p>
        </>
      ) : (
        <>
          <label htmlFor="t-seller" className={labelCls}>Seller</label>
          <input id="t-seller" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name or web address" className={inputCls} aria-describedby="t-seller-results" />
          <div id="t-seller-results" aria-live="polite">
            {found.state.status === "ready" && found.state.data.sellers.length === 0 && <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">No seller matches that.</p>}
            {found.state.status === "ready" && found.state.data.sellers.length > 0 && (
              <ul className="mt-1 divide-y divide-slate-100 rounded-lg border border-slate-200 dark:divide-slate-700 dark:border-slate-700">
                {found.state.data.sellers.slice(0, 8).map((s) => (
                  <li key={s.id}>
                    <button type="button" className="w-full px-3 py-2 text-left text-sm hover:bg-slate-50 dark:hover:bg-slate-700" onClick={() => onPick(s.id)}>
                      <span className="font-semibold">{s.displayName}</span> <span className="text-xs text-slate-500 dark:text-slate-400">/{s.slug}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </div>
  );
}

/** Finds the category or listing a terms version applies to. With nothing typed it shows the first few. */
export function TermsTargetPicker({ scope, value, knownName, onPick }: { scope: "CATEGORY" | "PRODUCT"; value: string | null; knownName?: string; onPick: (id: string) => void }) {
  const [q, setQ] = useState("");
  const [term, setTerm] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setTerm(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);
  const base = "/api/admin/market/terms/targets?scope=" + scope;
  type Targets = { targets: { id: string; name: string; detail: string }[] };
  const found = useApi<Targets>(value ? null : base + "&q=" + encodeURIComponent(term));
  const picked = useApi<Targets>(value && !knownName ? base + "&id=" + encodeURIComponent(value) : null);
  const text = scope === "CATEGORY"
    ? { label: "Category", hint: "Search categories", none: "There are no categories yet.", missing: "That category doesn't exist." }
    : { label: "Listing", hint: "Search by title or seller", none: "There are no listings yet.", missing: "That listing doesn't exist." };
  const name = knownName ?? (picked.state.status === "ready" ? picked.state.data.targets[0]?.name ?? text.missing : picked.state.status === "error" ? picked.state.error : "Loading...");

  return (
    <div>
      {value ? (
        <>
          <p className={labelCls}>{text.label}</p>
          <p className="flex items-center gap-2 text-sm">
            <span className="font-semibold" data-testid="picked-target">{name}</span>
            <button type="button" className={quietBtn} onClick={() => onPick("")}>Change</button>
          </p>
        </>
      ) : (
        <>
          <label htmlFor="t-target" className={labelCls}>{text.label}</label>
          <input id="t-target" type="search" maxLength={120} value={q} onChange={(e) => setQ(e.target.value)} placeholder={text.hint} className={inputCls} aria-describedby="t-target-results" />
          <div id="t-target-results" aria-live="polite">
            {found.state.status === "error" && <p className="mt-1 text-xs font-semibold text-red-700 dark:text-red-300">{found.state.error}</p>}
            {found.state.status === "ready" && found.state.data.targets.length === 0 && (
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{term ? "Nothing matches that." : text.none}</p>
            )}
            {found.state.status === "ready" && found.state.data.targets.length > 0 && (
              <ul className="mt-1 divide-y divide-slate-100 rounded-lg border border-slate-200 dark:divide-slate-700 dark:border-slate-700">
                {found.state.data.targets.map((t) => (
                  <li key={t.id}>
                    <button type="button" className="w-full px-3 py-2 text-left text-sm hover:bg-slate-50 dark:hover:bg-slate-700" onClick={() => onPick(t.id)}>
                      <span className="font-semibold">{t.name}</span> <span className="text-xs text-slate-500 dark:text-slate-400">{t.detail}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </div>
  );
}

/** Signed cents as dollars, for example -$12.34. */
export function fmtCents(cents: number): string {
  return (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
}

export function fmtDate(value: string | Date | null | undefined): string {
  if (!value) return "";
  const d = typeof value === "string" ? new Date(value) : value;
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

export function fmtDateTime(value: string | Date | null | undefined): string {
  if (!value) return "";
  const d = typeof value === "string" ? new Date(value) : value;
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
}

/** A date in the reader's own time zone, for pages built on the server, which can't know it yet. */
export function When({ value, time = false }: { value: string | null; time?: boolean }) {
  const [here, setHere] = useState(false);
  useEffect(() => setHere(true), []);
  if (!value) return null;
  const text = new Date(value).toLocaleString("en-US", {
    month: "short", day: "numeric", year: "numeric", ...(time ? { hour: "numeric", minute: "2-digit" } : {}), ...(here ? {} : { timeZone: "UTC", ...(time ? { timeZoneName: "short" } : {}) }),
  });
  return <time dateTime={value}>{text}</time>;
}
