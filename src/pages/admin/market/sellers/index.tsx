import Head from "next/head";
import Link from "next/link";
import { useRouter } from "next/router";
import { useEffect, useState } from "react";
import type { GetServerSideProps } from "next";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { StatusChip, type Tone } from "@/components/dashboard/parts";
import {
  EmptyState, ErrorState, MarketFlagBanner, MarketHeader, SimulatedBadge, SkeletonRows, TestBadge, apiRequest, cardCls, fmtDate, inputCls,
  labelCls, primaryBtn, quietBtn, tdCls, thCls, useApi,
} from "@/components/admin/market/ui";
import { InviteSeller, SellerInvitations } from "@/components/admin/market/SellerInvites";
import { loadMarketAdminBase, type MarketAdminBase } from "@/lib/market/admin-page";
import type { NextPageWithLayout } from "@/types/next";

type SellerRow = {
  id: string;
  displayName: string;
  slug: string;
  status: "DRAFT" | "ACTIVE" | "SUSPENDED" | "CLOSED";
  tier: "NEW" | "TRUSTED" | "TOP";
  isTest: boolean;
  stripeDetailsSubmitted: boolean;
  stripeTransfersActive: boolean;
  stripeSimulated: boolean;
  agreementAcceptedVersion: number | null;
  createdAt: string;
  owner: { id: string; name: string | null; email: string };
  _count: { members: number };
};
type ListResponse = { sellers: SellerRow[]; total: number; page: number; pageSize: number };

const STATUS_TONE: Record<SellerRow["status"], Tone> = { DRAFT: "neutral", ACTIVE: "ok", SUSPENDED: "watch", CLOSED: "neutral" };
const STATUS_TEXT: Record<SellerRow["status"], string> = { DRAFT: "Draft", ACTIVE: "Active", SUSPENDED: "Suspended", CLOSED: "Closed" };
const FILTERS: { value: string; label: string }[] = [
  { value: "", label: "All" },
  { value: "ACTIVE", label: "Active" },
  { value: "DRAFT", label: "Draft" },
  { value: "SUSPENDED", label: "Suspended" },
  { value: "CLOSED", label: "Closed" },
];

const TEST_FILTERS: { value: string; label: string }[] = [
  { value: "", label: "Everyone" },
  { value: "hide", label: "Real sellers" },
  { value: "only", label: "Test sellers" },
];

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

function slugFromName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
}

const AdminSellersPage: NextPageWithLayout<MarketAdminBase> = ({ market }) => {
  const router = useRouter();
  const status = one(router.query.status);
  const test = TEST_FILTERS.find((f) => f.value === one(router.query.test))?.value ?? "";
  const q = one(router.query.q);
  const page = Math.max(1, Number(one(router.query.page)) || 1);

  const [search, setSearch] = useState(q);
  useEffect(() => setSearch(q), [q]);

  function go(next: { status?: string; test?: string; q?: string; page?: number }) {
    const merged = { status, test, q, page: 1, ...next };
    const query: Record<string, string> = {};
    if (merged.status) query.status = merged.status;
    if (merged.test) query.test = merged.test;
    if (merged.q) query.q = merged.q;
    if (merged.page > 1) query.page = String(merged.page);
    router.replace({ pathname: router.pathname, query }, undefined, { shallow: true });
  }

  // Wait for the typing to settle before searching.
  useEffect(() => {
    if (search.trim() === q) return;
    const t = setTimeout(() => go({ q: search.trim() }), 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  const params = new URLSearchParams();
  if (status) params.set("status", status);
  if (test) params.set("test", test);
  if (q) params.set("q", q);
  if (page > 1) params.set("page", String(page));
  const { state, reload, refreshing } = useApi<ListResponse>(router.isReady ? "/api/admin/market/sellers?" + params.toString() : null);

  const [panel, setPanel] = useState<"add" | "invite" | null>(null);
  const [invites, setInvites] = useState(0);
  const filtered = Boolean(status || q || test);

  return (
    <div>
      <Head><title>Sellers | Admin</title></Head>
      <MarketFlagBanner market={market} />
      <MarketHeader
        current="/admin/market/sellers"
        title="Sellers"
        intro="People and businesses who sell on Fixer Market. Invite someone by email and they can set up their own shop."
        actions={
          <span className="flex flex-wrap gap-2">
            <button type="button" onClick={() => setPanel(panel === "add" ? null : "add")} aria-expanded={panel === "add"} aria-controls="add-seller" className={quietBtn}>
              {panel === "add" ? "Close" : "Add a seller"}
            </button>
            <button type="button" onClick={() => setPanel(panel === "invite" ? null : "invite")} aria-expanded={panel === "invite"} aria-controls="invite-seller" className={primaryBtn}>
              {panel === "invite" ? "Close" : "Invite a seller"}
            </button>
          </span>
        }
      />

      {panel === "add" && <AddSeller onDone={() => { setPanel(null); reload(); }} />}
      {panel === "invite" && <InviteSeller marketOn={market.on} onSent={() => { setInvites((n) => n + 1); reload(); }} onDone={() => setPanel(null)} />}

      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div className="min-w-[14rem] flex-1">
          <label htmlFor="seller-search" className={labelCls}>Search</label>
          <input id="seller-search" type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name, web address or owner email" className={inputCls} />
        </div>
        <div role="group" aria-label="Filter by status" className="flex flex-wrap gap-1">
          {FILTERS.map((f) => (
            <button
              key={f.value}
              type="button"
              aria-pressed={status === f.value}
              onClick={() => go({ status: f.value })}
              className={`rounded-full px-3 py-1.5 text-sm font-semibold ${status === f.value ? "bg-navy text-white dark:bg-sky-500 dark:text-slate-900" : "border border-slate-200 text-slate-600 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-700"}`}
            >
              {f.label}
            </button>
          ))}
        </div>
        <div>
          <label htmlFor="seller-test" className={labelCls}>Show</label>
          <select id="seller-test" value={test} onChange={(e) => go({ test: e.target.value })} className={inputCls}>
            {TEST_FILTERS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
          </select>
        </div>
      </div>

      {state.status === "error" && <ErrorState message={state.error} onRetry={reload} />}

      {state.status === "ready" && state.data.sellers.length === 0 && (
        filtered ? (
          <EmptyState title="No sellers match that." action={<button type="button" className={quietBtn} onClick={() => { setSearch(""); router.replace({ pathname: router.pathname, query: {} }, undefined, { shallow: true }); }}>Clear search and filters</button>}>
            Try a different spelling, or clear the filters.
          </EmptyState>
        ) : (
          <EmptyState title="No sellers yet." action={<button type="button" className={primaryBtn} onClick={() => setPanel("invite")}>Invite the first seller</button>}>
            Invite someone by email. They don't need an account yet. Nothing shows to the public until the marketplace is switched on.
          </EmptyState>
        )
      )}

      {(state.status === "loading" || (state.status === "ready" && state.data.sellers.length > 0)) && (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800" aria-busy={state.status === "loading" || refreshing}>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <caption className="sr-only">Sellers{state.status === "ready" ? `, ${state.data.total} in total` : ""}</caption>
              <thead className="border-b border-slate-100 bg-slate-50 dark:border-slate-700 dark:bg-slate-900">
                <tr>
                  <th scope="col" className={thCls}>Seller</th>
                  <th scope="col" className={thCls}>Owner</th>
                  <th scope="col" className={thCls}>Status</th>
                  <th scope="col" className={thCls}>Tier</th>
                  <th scope="col" className={thCls}>Payments</th>
                  <th scope="col" className={thCls}>Agreement</th>
                  <th scope="col" className={thCls}>Team</th>
                  <th scope="col" className={thCls}>Added</th>
                </tr>
              </thead>
              {state.status === "loading" ? (
                <SkeletonRows rows={5} cols={8} />
              ) : (
                <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
                  {state.data.sellers.map((s) => (
                    <tr key={s.id} className="hover:bg-slate-50 dark:hover:bg-slate-900/40">
                      <th scope="row" className={`${tdCls} text-left font-normal`}>
                        <Link href={`/admin/market/sellers/${s.id}`} className="font-bold text-navy underline-offset-2 hover:underline dark:text-sky-200">{s.displayName}</Link>
                        <span className="block text-xs text-slate-500 dark:text-slate-400">/{s.slug}</span>
                      </th>
                      <td className={tdCls}>
                        <span className="block">{s.owner.name ?? s.owner.email}</span>
                        {s.owner.name && <span className="block text-xs text-slate-500 dark:text-slate-400">{s.owner.email}</span>}
                      </td>
                      <td className={tdCls}>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <StatusChip tone={STATUS_TONE[s.status]}>{STATUS_TEXT[s.status]}</StatusChip>
                          {s.isTest && <TestBadge />}
                          {s.stripeSimulated && <SimulatedBadge />}
                        </div>
                      </td>
                      <td className={tdCls}>{s.tier.charAt(0) + s.tier.slice(1).toLowerCase()}</td>
                      <td className={tdCls}>
                        {s.stripeTransfersActive ? <StatusChip tone="ok">Ready for payouts</StatusChip> : s.stripeDetailsSubmitted ? <StatusChip tone="watch">Waiting on Stripe</StatusChip> : <StatusChip tone="neutral">Not set up</StatusChip>}
                      </td>
                      <td className={tdCls}>{s.agreementAcceptedVersion ? <StatusChip tone="ok">{`Accepted v${s.agreementAcceptedVersion}`}</StatusChip> : <StatusChip tone="neutral">Not signed</StatusChip>}</td>
                      <td className={`${tdCls} tabular-nums`}>{s._count.members}</td>
                      <td className={`${tdCls} whitespace-nowrap`}>{fmtDate(s.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              )}
            </table>
          </div>
          {state.status === "ready" && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 px-4 py-3 text-sm text-slate-500 dark:border-slate-700 dark:text-slate-300">
              <span>{state.data.total} {state.data.total === 1 ? "seller" : "sellers"}</span>
              <span className="flex items-center gap-2">
                <button type="button" className={quietBtn} disabled={page <= 1} onClick={() => go({ page: page - 1 })}>Previous</button>
                <span>Page {state.data.page} of {Math.max(1, Math.ceil(state.data.total / state.data.pageSize))}</span>
                <button type="button" className={quietBtn} disabled={page * state.data.pageSize >= state.data.total} onClick={() => go({ page: page + 1 })}>Next</button>
              </span>
            </div>
          )}
        </div>
      )}

      <SellerInvitations refreshKey={invites} />
    </div>
  );
};

function AddSeller({ onDone }: { onDone: () => void }) {
  const [email, setEmail] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [tier, setTier] = useState("NEW");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ id: string; name: string } | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await apiRequest<{ seller: { id: string; displayName: string } }>("/api/admin/market/sellers", {
      method: "POST",
      body: { email: email.trim(), displayName: displayName.trim(), slug: slug.trim(), tier },
    });
    setBusy(false);
    if (res.ok) setCreated({ id: res.data.seller.id, name: res.data.seller.displayName });
    else setError(res.error);
  }

  if (created) {
    return (
      <section className={`${cardCls} mx-auto mb-6 max-w-3xl`} aria-live="polite">
        <p className="text-sm font-semibold text-green-800 dark:text-green-300">{created.name} was added as a draft seller.</p>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-300">Open the seller to check the details and make them active when they're ready.</p>
        <div className="mt-3 flex gap-2">
          <Link href={`/admin/market/sellers/${created.id}`} className={primaryBtn}>Open seller</Link>
          <button type="button" className={quietBtn} onClick={onDone}>Back to the list</button>
        </div>
      </section>
    );
  }

  return (
    <form id="add-seller" onSubmit={submit} className={`${cardCls} mx-auto mb-6 max-w-3xl`} aria-label="Add a seller">
      <h2 className="font-display text-xl font-normal text-slate-900 dark:text-slate-100">Add a seller</h2>
      <p className="mt-1 text-sm text-slate-500 dark:text-slate-300">The owner needs an account already. They become the seller's owner and first team member.</p>
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <label htmlFor="new-owner" className={labelCls}>Owner's email</label>
          <input id="new-owner" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} className={inputCls} autoComplete="off" />
        </div>
        <div>
          <label htmlFor="new-name" className={labelCls}>Shop name</label>
          <input
            id="new-name"
            required
            maxLength={120}
            value={displayName}
            onChange={(e) => {
              setDisplayName(e.target.value);
              if (!slugTouched) setSlug(slugFromName(e.target.value));
            }}
            className={inputCls}
          />
        </div>
        <div>
          <label htmlFor="new-slug" className={labelCls}>Web address</label>
          <input id="new-slug" required value={slug} onChange={(e) => { setSlug(e.target.value.toLowerCase()); setSlugTouched(true); }} aria-describedby="new-slug-help" className={inputCls} />
          <p id="new-slug-help" className="mt-1 text-xs text-slate-500 dark:text-slate-400">Lowercase letters, numbers and single hyphens. Words like admin and cart are reserved.</p>
        </div>
        <div>
          <label htmlFor="new-tier" className={labelCls}>Tier</label>
          <select id="new-tier" value={tier} onChange={(e) => setTier(e.target.value)} className={inputCls}>
            <option value="NEW">New</option>
            <option value="TRUSTED">Trusted</option>
            <option value="TOP">Top</option>
          </select>
        </div>
      </div>
      {error && <p role="alert" className="mt-4 text-sm font-semibold text-red-700 dark:text-red-300">{error}</p>}
      <div className="mt-5 flex gap-2">
        <button type="submit" disabled={busy} className={primaryBtn}>{busy ? "Adding..." : "Add seller"}</button>
        <button type="button" onClick={onDone} disabled={busy} className={quietBtn}>Cancel</button>
      </div>
    </form>
  );
}

AdminSellersPage.getLayout = (page) => <AdminLayout darkReady>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps<MarketAdminBase> = async (ctx) => {
  const r = await loadMarketAdminBase(ctx);
  if ("redirect" in r) return { redirect: r.redirect };
  return { props: r.base };
};

export default AdminSellersPage;
