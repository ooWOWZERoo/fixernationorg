import Head from "next/head";
import Link from "next/link";
import { useRouter } from "next/router";
import { useEffect, useState } from "react";
import type { GetServerSideProps } from "next";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { FilterStatCard, StatusChip, type Tone } from "@/components/dashboard/parts";
import {
  ConfirmDialog, EmptyState, ErrorState, MarketFlagBanner, MarketHeader, SkeletonRows, TestBadge, apiRequest, cardCls, dangerBtn, fmtCents, fmtDate, fmtDateTime,
  inputCls, labelCls, primaryBtn, quietBtn, tdCls, thCls, useApi,
} from "@/components/admin/market/ui";
import { SlideOut } from "@/components/admin/market/SlideOut";
import { loadMarketAdminBase, type MarketAdminBase } from "@/lib/market/admin-page";
import { MODERATION_STATUSES, REASON_MAX, REVIEW_CHECKLIST, composeRejectionReason, reasonProblem, type ModerationStatus } from "@/lib/market/moderation-rules";
import type { DepositAttention } from "@/lib/market/moderation";
import { returnText, returnTermsOf } from "@/lib/market/return-terms";
import type { RuleHit } from "@/lib/market/prohibited-match";
import { SEVERITY_LABEL } from "@/lib/market/prohibited-policy";
import type { NextPageWithLayout } from "@/types/next";

type Row = {
  id: string;
  title: string;
  type: "GOODS_PHYSICAL" | "GOODS_DIGITAL" | "SERVICE";
  status: ModerationStatus | "DRAFT";
  priceCents: number;
  updatedAt: string;
  unpublishedBy: "SELLER" | "ADMIN" | null;
  category: { name: string };
  seller: { id: string; displayName: string; status: string; isTest: boolean };
  _count: { media: number };
};
type ListResponse = { listings: Row[]; total: number; page: number; pageSize: number; counts: Record<string, number>; depositAttention: DepositAttention[] };

type Detail = {
  listing: {
    id: string;
    title: string;
    type: Row["type"];
    status: ModerationStatus | "DRAFT";
    description: string;
    priceCents: number;
    handlingDays: number | null;
    returnsAccepted: boolean | null;
    returnWindowDays: number | null;
    returnShippingPaidBy: "BUYER" | "SELLER" | null;
    restockingFeeBps: number | null;
    returnNote: string | null;
    rejectionReason: string | null;
    unpublishedBy: "SELLER" | "ADMIN" | null;
    unpublishedAt: string | null;
    unpublishReason: string | null;
    updatedAt: string;
    category: { id: string; name: string };
    shippingProfile: { id: string; name: string } | null;
    variants: { id: string; label: string; priceCents: number | null; stockQty: number | null; active: boolean }[];
    media: { id: string; kind: "IMAGE" | "VIDEO"; url: string }[];
    serviceDetail: { durationMinutes: number; depositBps: number; cancelFreeHours: number | null; leadTimeHours: number } | null;
    territories: { territory: { id: string; name: string; scope: string } }[];
    seller: { id: string; displayName: string; status: string; isTest: boolean };
  };
  problems: string[];
  ruleHits: RuleHit[];
};

const TAB: Record<ModerationStatus, { label: string; hint: string }> = {
  PENDING_REVIEW: { label: "Waiting for review", hint: "Oldest first" },
  APPROVED: { label: "Live", hint: "On the shop now" },
  UNPUBLISHED: { label: "Taken off", hint: "By the seller or us" },
  REJECTED: { label: "Sent back", hint: "Waiting on the seller" },
};
const STATUS_CHIP: Record<string, { tone: Tone; text: string }> = {
  DRAFT: { tone: "neutral", text: "Draft" },
  PENDING_REVIEW: { tone: "watch", text: "Waiting for review" },
  APPROVED: { tone: "ok", text: "Live" },
  REJECTED: { tone: "action", text: "Sent back" },
  UNPUBLISHED: { tone: "neutral", text: "Taken off" },
};
const TYPE_TEXT: Record<Row["type"], string> = { GOODS_PHYSICAL: "Physical item", GOODS_DIGITAL: "Digital item", SERVICE: "Service" };

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

function waited(from: string): string {
  const days = Math.floor((Date.now() - new Date(from).getTime()) / 86_400_000);
  return days < 1 ? "Today" : days === 1 ? "1 day" : days + " days";
}

const ModerationPage: NextPageWithLayout<MarketAdminBase> = ({ market }) => {
  const router = useRouter();
  const statusParam = one(router.query.status);
  const status: ModerationStatus = (MODERATION_STATUSES as readonly string[]).includes(statusParam) ? (statusParam as ModerationStatus) : "PENDING_REVIEW";
  const q = one(router.query.q);
  const page = Math.max(1, Number(one(router.query.page)) || 1);
  const openId = one(router.query.id);
  const [search, setSearch] = useState(q);
  useEffect(() => setSearch(q), [q]);
  const [notice, setNotice] = useState<string | null>(null);

  function go(next: { status?: ModerationStatus; q?: string; page?: number; id?: string | null }) {
    const merged = { status, q, page: 1, id: openId || null, ...next };
    const query: Record<string, string> = {};
    if (merged.status !== "PENDING_REVIEW") query.status = merged.status;
    if (merged.q) query.q = merged.q;
    if (merged.page > 1) query.page = String(merged.page);
    if (merged.id) query.id = merged.id;
    router.replace({ pathname: router.pathname, query }, undefined, { shallow: true });
  }

  useEffect(() => {
    if (search.trim() === q) return;
    const t = setTimeout(() => go({ q: search.trim() }), 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  const params = new URLSearchParams({ status });
  if (q) params.set("q", q);
  if (page > 1) params.set("page", String(page));
  const list = useApi<ListResponse>(router.isReady ? "/api/admin/market/moderation?" + params.toString() : null);
  const counts = list.state.status === "ready" ? list.state.data.counts : {};
  const oldest = status === "PENDING_REVIEW" && list.state.status === "ready" && page === 1 ? list.state.data.listings[0] : undefined;

  return (
    <div>
      <Head><title>Listing review | Admin</title></Head>
      <MarketFlagBanner market={market} />
      <MarketHeader
        current="/admin/market/moderation"
        title="Listing review"
        intro="Sellers send listings here before anyone can buy them. Look each one over, then approve it or send it back with a reason. You can also take a live listing off the shop."
        actions={<Link href="/admin/market/categories" className={quietBtn}>Manage categories</Link>}
      />

      <div aria-live="polite">{notice && <p className="mb-4 rounded-lg bg-green-50 px-4 py-2 text-sm font-semibold text-green-900 dark:bg-green-950 dark:text-green-100" data-testid="mod-notice">{notice}</p>}</div>

      <div role="group" aria-label="Show listings that are" className="mb-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {MODERATION_STATUSES.map((s) => (
          <FilterStatCard key={s} label={TAB[s].label} value={counts[s] ?? 0} hint={TAB[s].hint} active={status === s} onClick={() => go({ status: s })} />
        ))}
      </div>

      {oldest && (
        <p className="mb-4 text-sm text-slate-600 dark:text-slate-300">
          The longest wait is <strong>{waited(oldest.updatedAt)}</strong>, for <button type="button" className="font-semibold text-navy underline dark:text-sky-200" onClick={() => go({ id: oldest.id })}>{oldest.title}</button>.
        </p>
      )}

      {list.state.status === "ready" && <DepositAttentionList rows={list.state.data.depositAttention} onOpen={(id) => go({ id })} />}

      <div className="mb-4 max-w-md">
        <label htmlFor="mod-search" className={labelCls}>Search</label>
        <input id="mod-search" type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Listing title or shop name" className={inputCls} />
      </div>

      {list.state.status === "error" && <ErrorState message={list.state.error} onRetry={list.reload} />}

      {list.state.status === "ready" && list.state.data.listings.length === 0 && (
        q ? (
          <EmptyState title="Nothing matches that." action={<button type="button" className={quietBtn} onClick={() => { setSearch(""); go({ q: "" }); }}>Clear the search</button>}>
            Try a different spelling, or look under another tab.
          </EmptyState>
        ) : status === "PENDING_REVIEW" ? (
          <EmptyState title="You're all caught up.">Nothing is waiting for review. New listings show up here as soon as a seller sends them.</EmptyState>
        ) : (
          <EmptyState title="Nothing here yet.">Listings land here when they reach this stage.</EmptyState>
        )
      )}

      {(list.state.status === "loading" || (list.state.status === "ready" && list.state.data.listings.length > 0)) && (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800" aria-busy={list.state.status === "loading" || list.refreshing}>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <caption className="sr-only">{TAB[status].label} listings{list.state.status === "ready" ? `, ${list.state.data.total} in total` : ""}</caption>
              <thead className="border-b border-slate-100 bg-slate-50 dark:border-slate-700 dark:bg-slate-900">
                <tr>
                  <th scope="col" className={thCls}>Listing</th>
                  <th scope="col" className={thCls}>Shop</th>
                  <th scope="col" className={thCls}>Type</th>
                  <th scope="col" className={thCls}>Category</th>
                  <th scope="col" className={thCls}>Price</th>
                  <th scope="col" className={thCls}>Pictures</th>
                  <th scope="col" className={thCls}>{status === "PENDING_REVIEW" ? "Waiting" : "Last change"}</th>
                </tr>
              </thead>
              {list.state.status === "loading" ? (
                <SkeletonRows rows={5} cols={7} />
              ) : (
                <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
                  {list.state.data.listings.map((l) => (
                    <tr key={l.id} data-testid="mod-row" className="hover:bg-slate-50 dark:hover:bg-slate-900/40">
                      <th scope="row" className={`${tdCls} text-left font-normal`}>
                        <button type="button" onClick={() => go({ id: l.id })} className="text-left font-bold text-navy underline-offset-2 hover:underline dark:text-sky-200">{l.title}</button>
                        {l.status === "UNPUBLISHED" && l.unpublishedBy === "ADMIN" && <span className="block text-xs text-slate-500 dark:text-slate-400">Taken off by us</span>}
                      </th>
                      <td className={tdCls}>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Link href={`/admin/market/sellers/${l.seller.id}`} className="underline-offset-2 hover:underline">{l.seller.displayName}</Link>
                          {l.seller.isTest && <TestBadge />}
                          {l.seller.status !== "ACTIVE" && <StatusChip tone="watch">{l.seller.status.charAt(0) + l.seller.status.slice(1).toLowerCase()}</StatusChip>}
                        </div>
                      </td>
                      <td className={tdCls}>{TYPE_TEXT[l.type]}</td>
                      <td className={tdCls}>{l.category.name}</td>
                      <td className={`${tdCls} tabular-nums`}>{fmtCents(l.priceCents)}</td>
                      <td className={`${tdCls} tabular-nums`}>{l._count.media}</td>
                      <td className={`${tdCls} whitespace-nowrap`}>{status === "PENDING_REVIEW" ? waited(l.updatedAt) : fmtDate(l.updatedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              )}
            </table>
          </div>
          {list.state.status === "ready" && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 px-4 py-3 text-sm text-slate-500 dark:border-slate-700 dark:text-slate-300">
              <span>{list.state.data.total} {list.state.data.total === 1 ? "listing" : "listings"}</span>
              <span className="flex items-center gap-2">
                <button type="button" className={quietBtn} disabled={page <= 1} onClick={() => go({ page: page - 1 })}>Previous</button>
                <span>Page {list.state.data.page} of {Math.max(1, Math.ceil(list.state.data.total / list.state.data.pageSize))}</span>
                <button type="button" className={quietBtn} disabled={page * list.state.data.pageSize >= list.state.data.total} onClick={() => go({ page: page + 1 })}>Next</button>
              </span>
            </div>
          )}
        </div>
      )}

      <SlideOut open={openId !== ""} title="Review a listing" eyebrow="Listing" onClose={() => go({ id: null })}>
        {openId !== "" && (
          <ReviewPanel
            key={openId}
            id={openId}
            onDecided={(text) => {
              setNotice(text);
              list.reload();
            }}
          />
        )}
      </SlideOut>
    </div>
  );
};

export function DepositAttentionList({ rows, onOpen }: { rows: DepositAttention[]; onOpen: (id: string) => void }) {
  if (rows.length === 0) return null;
  return (
    <section aria-labelledby="mod-deposits" data-testid="mod-deposits" className="mb-5 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100">
      <h2 id="mod-deposits" className="font-bold">Live services nobody can book ({rows.length})</h2>
      <p className="mt-1 max-w-3xl">Their deposit can't be charged. They're still on the shop, and bookings already made aren't affected. Ask the seller to change the deposit or the price.</p>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[40rem]">
          <caption className="sr-only">Live services whose deposit can't be charged</caption>
          <thead><tr>{["Listing", "Shop", "Price", "What's wrong"].map((h) => <th key={h} scope="col" className="py-1 pr-4 text-left text-xs font-bold">{h}</th>)}</tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.listingId} className="align-top">
                <td className="py-1.5 pr-4"><button type="button" onClick={() => onOpen(r.listingId)} className="text-left font-semibold underline underline-offset-2">{r.title}</button></td>
                <td className="py-1.5 pr-4">{r.sellerName}</td>
                <td className="py-1.5 pr-4 tabular-nums">{fmtCents(r.priceCents)}</td>
                <td className="py-1.5">{r.problem}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** Prohibited-items rules the listing's words match. Shows nothing when there are none. */
export function RuleHits({ hits }: { hits: RuleHit[] }) {
  if (hits.length === 0) return null;
  return (
    <section aria-labelledby="mod-keywords" className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-700 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-200" data-testid="mod-keywords">
      <h3 id="mod-keywords" className="font-bold">Worth a closer look</h3>
      <p className="mt-1">Some words here match our list of things sellers can't sell, or can only sell with conditions. This is only a nudge. It's your call.</p>
      <ul className="mt-2 list-disc space-y-2 pl-5">
        {hits.map((h) => (
          <li key={h.id}>
            <strong>{h.label}</strong> ({SEVERITY_LABEL[h.severity].toLowerCase()}). Found {h.matched.map((k) => `"${k}"`).join(", ")}.
            <span className="block text-slate-600 dark:text-slate-300">{h.notes}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

type Mode = "reject" | "unpublish" | null;

function ReviewPanel({ id, onDecided }: { id: string; onDecided: (notice: string) => void }) {
  const { state, reload } = useApi<Detail>("/api/admin/market/moderation/" + encodeURIComponent(id));
  const [mode, setMode] = useState<Mode>(null);
  const [confirm, setConfirm] = useState<"approve" | "reinstate" | null>(null);
  const [checks, setChecks] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (state.status === "loading") return <div aria-busy="true" className="h-48 rounded-xl bg-slate-200 motion-safe:animate-pulse dark:bg-slate-700" />;
  if (state.status === "error") return <ErrorState message={state.httpStatus === 404 ? "That listing doesn't exist any more." : state.error} onRetry={reload} />;

  const { listing: l, problems, ruleHits } = state.data;
  const returns = returnText(returnTermsOf(l));
  const chip = STATUS_CHIP[l.status];
  const sellerActive = l.seller.status === "ACTIVE";
  const rejectText = composeRejectionReason(checks, note);
  const rejectProblem = reasonProblem(rejectText, "a reason");
  const unpublishProblem = reasonProblem(reason, "a reason");

  async function decide(body: { action: "approve" | "reinstate" } | { action: "reject" | "unpublish"; reason: string }, done: string) {
    setBusy(true);
    setError(null);
    const res = await apiRequest("/api/admin/market/moderation/" + encodeURIComponent(id) + "/decision", { method: "POST", body });
    setBusy(false);
    setConfirm(null);
    if (res.ok) {
      setMode(null);
      onDecided(done);
      reload();
    } else {
      setError(res.error);
      reload();
    }
  }

  return (
    <div className="space-y-5" data-testid="mod-panel">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="sr-only">{l.title}</h3>
        <span data-testid="mod-status"><StatusChip tone={chip.tone}>{chip.text}</StatusChip></span>
        <span className="text-sm text-slate-600 dark:text-slate-300">
          {TYPE_TEXT[l.type]} in {l.category.name} at {fmtCents(l.priceCents)}
        </span>
      </div>
      <p className="text-sm text-slate-600 dark:text-slate-300">
        From <Link href={`/admin/market/sellers/${l.seller.id}`} className="font-semibold text-navy underline dark:text-sky-200">{l.seller.displayName}</Link>
        {l.seller.isTest && <> <TestBadge /></>}. Last changed {fmtDateTime(l.updatedAt)}.
      </p>
      <p className="text-xl font-display text-slate-900 dark:text-white">{l.title}</p>

      {!sellerActive && (
        <p role="status" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100">
          This seller is {l.seller.status.toLowerCase()}, so their listings are hidden and can't be approved or sent back until the seller is active again.
        </p>
      )}
      {sellerActive && problems.length > 0 && (l.status === "PENDING_REVIEW" || l.status === "UNPUBLISHED") && (
        <section aria-labelledby="mod-problems" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100">
          <h3 id="mod-problems" className="font-bold">This listing can't go live yet</h3>
          <p className="mt-1">The seller still has to sort these out. It's what they see on their side.</p>
          <ul className="mt-2 list-disc space-y-1 pl-5" data-testid="mod-problems">{problems.map((p) => <li key={p}>{p}</li>)}</ul>
        </section>
      )}
      <RuleHits hits={ruleHits} />

      {l.status === "UNPUBLISHED" && (
        <section className={cardCls} aria-labelledby="mod-down">
          <h3 id="mod-down" className="font-bold text-slate-900 dark:text-white">{l.unpublishedBy === "ADMIN" ? "We took this off the shop" : "The seller took this off the shop"}</h3>
          {l.unpublishedAt && <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">{fmtDateTime(l.unpublishedAt)}</p>}
          {l.unpublishReason && <p className="mt-2 whitespace-pre-wrap break-words text-sm">{l.unpublishReason}</p>}
          {l.unpublishedBy === "ADMIN" && <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">The seller can't edit it or put it back. Only an admin can.</p>}
        </section>
      )}
      {l.status === "REJECTED" && l.rejectionReason && (
        <section className={cardCls} aria-labelledby="mod-why">
          <h3 id="mod-why" className="font-bold text-slate-900 dark:text-white">Why it was sent back</h3>
          <p className="mt-2 whitespace-pre-wrap break-words text-sm">{l.rejectionReason}</p>
        </section>
      )}

      <section aria-labelledby="mod-desc">
        <h3 id="mod-desc" className={labelCls}>Description</h3>
        <p className="whitespace-pre-wrap break-words text-sm">{l.description}</p>
      </section>

      <section aria-labelledby="mod-pics">
        <h3 id="mod-pics" className={labelCls}>Pictures and video ({l.media.length})</h3>
        {l.media.length === 0 ? (
          <p className="text-sm text-slate-600 dark:text-slate-300">None added.</p>
        ) : (
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {l.media.map((m) => (
              <li key={m.id} className="overflow-hidden rounded-lg border border-slate-200 dark:border-slate-600">
                {m.kind === "IMAGE" ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={m.url} alt="" className="aspect-square w-full object-cover" loading="lazy" />
                ) : (
                  <a href={m.url} target="_blank" rel="noreferrer noopener" className="block p-3 text-sm font-semibold text-navy underline dark:text-sky-200">Open video</a>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {l.variants.length > 0 && (
        <section aria-labelledby="mod-options">
          <h3 id="mod-options" className={labelCls}>Options</h3>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <caption className="sr-only">Options for this listing</caption>
              <thead><tr><th scope="col" className={thCls}>Option</th><th scope="col" className={thCls}>Price</th><th scope="col" className={thCls}>In stock</th></tr></thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
                {l.variants.map((v) => (
                  <tr key={v.id}>
                    <td className={tdCls}>{v.label}{!v.active && <span className="text-slate-500 dark:text-slate-400"> (off)</span>}</td>
                    <td className={`${tdCls} tabular-nums`}>{fmtCents(v.priceCents ?? l.priceCents)}</td>
                    <td className={`${tdCls} tabular-nums`}>{v.stockQty === null ? "Unlimited" : v.stockQty}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {l.type === "GOODS_PHYSICAL" && (
        <p className="text-sm">Shipping profile: <strong>{l.shippingProfile?.name ?? "None chosen"}</strong>{l.handlingDays !== null && <>. Packed and sent within {l.handlingDays} {l.handlingDays === 1 ? "day" : "days"}.</>}</p>
      )}
      {l.type !== "SERVICE" && <p className="text-sm">Returns: {returns ? [...returns.lines, ...(returns.note ? ["The seller adds: " + returns.note] : [])].join(" ") : "Not set. The default on the Policy page counts."}</p>}
      {l.type === "SERVICE" && l.serviceDetail && (
        <p className="text-sm">
          Takes {l.serviceDetail.durationMinutes} minutes. Deposit {l.serviceDetail.depositBps / 100}%. Needs {l.serviceDetail.leadTimeHours} hours' notice.
          {l.territories.length > 0 ? " Offered in " + l.territories.map((t) => t.territory.name).join(", ") + "." : " No service area yet."}
        </p>
      )}

      {error && <p role="alert" className="text-sm font-semibold text-red-700 dark:text-red-300">{error}</p>}

      {l.status === "PENDING_REVIEW" && mode === null && (
        <div className="flex flex-wrap gap-2 border-t border-slate-100 pt-4 dark:border-slate-700">
          <button type="button" data-testid="mod-approve" className={primaryBtn} disabled={busy || !sellerActive || problems.length > 0} onClick={() => setConfirm("approve")}>Approve</button>
          <button type="button" data-testid="mod-reject" className={quietBtn} disabled={busy || !sellerActive} onClick={() => { setMode("reject"); setError(null); }}>Send back with a reason</button>
        </div>
      )}

      {l.status === "PENDING_REVIEW" && mode === "reject" && (
        <form
          className="space-y-4 border-t border-slate-100 pt-4 dark:border-slate-700"
          aria-label="Send back with a reason"
          onSubmit={(e) => {
            e.preventDefault();
            if (!rejectProblem) void decide({ action: "reject", reason: rejectText }, "Sent back. The seller has been told why.");
          }}
        >
          <fieldset>
            <legend className={labelCls}>What needs fixing</legend>
            <ul className="space-y-2">
              {REVIEW_CHECKLIST.map((c) => (
                <li key={c.id}>
                  <label className="flex items-start gap-2 text-sm">
                    <input type="checkbox" className="mt-0.5" checked={checks.includes(c.id)} onChange={(e) => setChecks(e.target.checked ? [...checks, c.id] : checks.filter((x) => x !== c.id))} />
                    <span>{c.label}</span>
                  </label>
                </li>
              ))}
            </ul>
          </fieldset>
          <div>
            <label htmlFor="mod-note" className={labelCls}>Anything to add</label>
            <textarea id="mod-note" rows={3} value={note} onChange={(e) => setNote(e.target.value)} className={inputCls} />
          </div>
          <div>
            <p className={labelCls}>What the seller will read</p>
            <p className="whitespace-pre-wrap break-words rounded-lg bg-slate-50 px-3 py-2 text-sm dark:bg-slate-900" data-testid="mod-reject-preview">{rejectText || "Tick something or write a note."}</p>
            <p className={`mt-1 text-xs ${rejectText.length > REASON_MAX ? "font-semibold text-red-700 dark:text-red-300" : "text-slate-500 dark:text-slate-400"}`}>{rejectText.length} of {REASON_MAX} characters</p>
          </div>
          <div className="flex gap-2">
            <button type="submit" data-testid="mod-reject-send" className={dangerBtn} disabled={busy || rejectProblem !== null}>{busy ? "Sending..." : "Send it back"}</button>
            <button type="button" className={quietBtn} disabled={busy} onClick={() => setMode(null)}>Cancel</button>
          </div>
        </form>
      )}

      {l.status === "APPROVED" && mode === null && (
        <div className="border-t border-slate-100 pt-4 dark:border-slate-700">
          <p className="mb-2 text-sm text-slate-600 dark:text-slate-300">Taking it off the shop hides it from buyers at once. The seller can't put it back. Only an admin can.</p>
          <button type="button" data-testid="mod-unpublish" className={dangerBtn} disabled={busy} onClick={() => { setMode("unpublish"); setError(null); }}>Take off the shop</button>
        </div>
      )}
      {l.status === "APPROVED" && mode === "unpublish" && (
        <form
          className="space-y-4 border-t border-slate-100 pt-4 dark:border-slate-700"
          aria-label="Take off the shop"
          onSubmit={(e) => {
            e.preventDefault();
            if (!unpublishProblem) void decide({ action: "unpublish", reason: reason.trim() }, "Taken off the shop. The seller has been told why.");
          }}
        >
          <div>
            <label htmlFor="mod-reason" className={labelCls}>Why is it coming down?</label>
            <textarea id="mod-reason" rows={4} value={reason} onChange={(e) => setReason(e.target.value)} aria-describedby="mod-reason-help" className={inputCls} />
            <p id="mod-reason-help" className={`mt-1 text-xs ${reason.trim().length > REASON_MAX ? "font-semibold text-red-700 dark:text-red-300" : "text-slate-500 dark:text-slate-400"}`}>The seller reads this. {reason.trim().length} of {REASON_MAX} characters.</p>
          </div>
          <div className="flex gap-2">
            <button type="submit" data-testid="mod-unpublish-send" className={dangerBtn} disabled={busy || unpublishProblem !== null}>{busy ? "Working..." : "Take it off the shop"}</button>
            <button type="button" className={quietBtn} disabled={busy} onClick={() => setMode(null)}>Cancel</button>
          </div>
        </form>
      )}

      {l.status === "UNPUBLISHED" && (
        <div className="border-t border-slate-100 pt-4 dark:border-slate-700">
          <button type="button" data-testid="mod-reinstate" className={primaryBtn} disabled={busy || !sellerActive || problems.length > 0} onClick={() => setConfirm("reinstate")}>Put it back on the shop</button>
        </div>
      )}

      <ConfirmDialog
        open={confirm !== null}
        title={confirm === "approve" ? `Approve "${l.title}"?` : `Put "${l.title}" back on the shop?`}
        confirmLabel={confirm === "approve" ? "Approve it" : "Put it back"}
        busy={busy}
        error={error}
        onCancel={() => setConfirm(null)}
        onConfirm={() => void decide({ action: confirm === "approve" ? "approve" : "reinstate" }, confirm === "approve" ? "Approved. It's live and the seller has been told." : "Back on the shop. The seller has been told.")}
      >
        <p>Buyers can see it as soon as you confirm, and the seller gets a message.</p>
      </ConfirmDialog>
    </div>
  );
}

ModerationPage.getLayout = (page) => <AdminLayout darkReady>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps<MarketAdminBase> = async (ctx) => {
  const r = await loadMarketAdminBase(ctx);
  if ("redirect" in r) return { redirect: r.redirect };
  return { props: r.base };
};

export default ModerationPage;
