import Head from "next/head";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import type { GetServerSideProps } from "next";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { StatusChip, type Tone } from "@/components/dashboard/parts";
import {
  ConfirmDialog, EmptyState, ErrorState, MarketFlagBanner, MarketHeader, SimulatedBadge, SuperAdminNote, TestBadge, apiRequest, cardCls,
  fmtDate, fmtDateTime, inputCls, labelCls, primaryBtn, quietBtn, tdCls, thCls, useApi,
} from "@/components/admin/market/ui";
import { loadMarketAdminBase, type MarketAdminBase } from "@/lib/market/admin-page";
import { describeAudit } from "@/lib/market/audit-text";
import { STEP_TITLES, isWaiting, nextStep, stepChip, stepText, type ChecklistStep } from "@/lib/market/checklist";
import { connectView, requirementList } from "@/lib/market/onboarding";
import { canChangeStatus, type SellerStatusName } from "@/lib/market/seller-rules";
import { FIELD_GROUPS, fieldSources, formatField, scopeLabel } from "@/lib/market/terms-form";
import type { TermsFields, TermsScopeName } from "@/lib/market/terms";
import type { NextPageWithLayout } from "@/types/next";

interface Props extends MarketAdminBase {
  sellerId: string;
}

type Person = { id: string; name: string | null; email: string };
type Member = { id: string; role: "OWNER" | "MANAGER" | "STAFF"; createdAt: string; user: Person };
type Seller = {
  id: string;
  displayName: string;
  slug: string;
  status: SellerStatusName;
  tier: "NEW" | "TRUSTED" | "TOP";
  isTest: boolean;
  bio: string | null;
  logoUrl: string | null;
  timezone: string;
  stripeAccountId: string | null;
  stripeDetailsSubmitted: boolean;
  stripeTransfersActive: boolean;
  stripeRequirementsDue: unknown;
  stripeSyncedAt: string | null;
  stripeSimulated: boolean;
  agreementAcceptedVersion: number | null;
  suspendedAt: string | null;
  suspendedReason: string | null;
  createdAt: string;
  owner: Person;
  members: Member[];
};
type TermsRowJson = TermsFields & { id: string; scope: TermsScopeName; scopeRef: string | null; version: number; effectiveFrom: string; effectiveTo: string | null };
type Resolved = { at: string; terms: TermsFields; sources: { id: string; version: number }[]; rows: TermsRowJson[] };
type AuditEntry = { id: string; action: string; actorEmail: string | null; metadata: Record<string, unknown> | null; createdAt: string };
type AuditResponse = { entries: AuditEntry[]; total: number; page: number; pageSize: number };

const STATUS_TONE: Record<SellerStatusName, Tone> = { DRAFT: "neutral", ACTIVE: "ok", SUSPENDED: "watch", CLOSED: "neutral" };
const STATUS_TEXT: Record<SellerStatusName, string> = { DRAFT: "Draft", ACTIVE: "Active", SUSPENDED: "Suspended", CLOSED: "Closed" };
const ROLE_TEXT = { OWNER: "Owner", MANAGER: "Manager", STAFF: "Staff" } as const;

const AdminSellerPage: NextPageWithLayout<Props> = ({ market, isSuper, sellerId }) => {
  const url = "/api/admin/market/sellers/" + encodeURIComponent(sellerId);
  const { state, reload } = useApi<{ seller: Seller; checklist: ChecklistStep[]; testLocked: boolean }>(url);
  const [notice, setNotice] = useState<string | null>(null);
  const [checks, setChecks] = useState(0);

  const data = state.status === "ready" ? state.data : null;
  const seller = data?.seller ?? null;

  return (
    <div>
      <Head><title>{seller ? `${seller.displayName} | Sellers | Admin` : "Seller | Admin"}</title></Head>
      <MarketFlagBanner market={market} />
      <MarketHeader
        current="/admin/market/sellers"
        title={seller ? seller.displayName : "Seller"}
        intro={seller ? `/${seller.slug}, added ${fmtDate(seller.createdAt)}` : "Loading the seller's details."}
        actions={<Link href="/admin/market/sellers" className={quietBtn}>All sellers</Link>}
      />

      <div aria-live="polite">
        {notice && <p className="mb-4 rounded-lg bg-green-50 px-4 py-2 text-sm font-semibold text-green-900 dark:bg-green-950 dark:text-green-100">{notice}</p>}
      </div>

      {state.status === "loading" && (
        <div aria-busy="true" className="space-y-4">
          {[0, 1, 2].map((i) => <div key={i} className="h-32 rounded-xl bg-slate-200 motion-safe:animate-pulse dark:bg-slate-800" />)}
        </div>
      )}
      {state.status === "error" && state.httpStatus === 404 && (
        <EmptyState title="That seller doesn't exist." action={<Link href="/admin/market/sellers" className={primaryBtn}>Back to sellers</Link>}>
          Check the address, or pick a seller from the list.
        </EmptyState>
      )}
      {state.status === "error" && state.httpStatus !== 404 && <ErrorState message={state.error} onRetry={reload} />}

      {data && seller && (
        <div className="space-y-6">
          <StatusPanel seller={seller} onChanged={(msg) => { setNotice(msg); reload(); }} />
          <div className="grid gap-6 lg:grid-cols-2">
            <div className="space-y-6">
              <SetupPanel steps={data.checklist} />
              <TestPanel key={String(seller.isTest)} seller={seller} locked={data.testLocked} onChanged={(msg) => { setNotice(msg); reload(); }} />
              <ConnectPanel seller={seller} onChecked={() => { setChecks((n) => n + 1); reload(); }} />
            </div>
            <TermsPanel sellerId={seller.id} isSuper={isSuper} refreshKey={seller.tier} />
          </div>
          <ProfilePanel seller={seller} isSuper={isSuper} onSaved={() => { setNotice("Saved."); reload(); }} />
          <TeamPanel seller={seller} onChanged={(msg) => { setNotice(msg); reload(); }} />
          <AuditPanel sellerId={seller.id} refreshKey={seller.status + seller.tier + seller.members.length + seller.slug + seller.displayName + seller.isTest + (seller.stripeSyncedAt ?? "") + checks} />
        </div>
      )}
    </div>
  );
};

function StatusPanel({ seller, onChanged }: { seller: Seller; onChanged: (message: string) => void }) {
  const [dialog, setDialog] = useState<null | "suspend" | "close" | "activate" | "reinstate">(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const can = (to: SellerStatusName) => canChangeStatus(seller.status, to);
  const cancel = () => {
    setDialog(null);
    setError(null);
  };

  async function run(body: Record<string, unknown>, done: string) {
    setBusy(true);
    setError(null);
    const res = await apiRequest("/api/admin/market/sellers/" + seller.id, { method: "PATCH", body });
    setBusy(false);
    if (res.ok) {
      setDialog(null);
      setReason("");
      onChanged(done);
    } else setError(res.error);
  }

  return (
    <section aria-labelledby="status-title" className={cardCls}>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 id="status-title" className="sr-only">Status</h2>
          <div className="flex flex-wrap items-center gap-2">
            <StatusChip tone={STATUS_TONE[seller.status]}>{STATUS_TEXT[seller.status]}</StatusChip>
            {seller.isTest && <TestBadge />}
            {seller.stripeSimulated && <SimulatedBadge />}
            <span className="text-sm text-slate-500 dark:text-slate-300">{seller.tier.charAt(0) + seller.tier.slice(1).toLowerCase()} tier</span>
          </div>
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
            Owner: <span className="font-semibold">{seller.owner.name ?? seller.owner.email}</span>
            {seller.owner.name && <span className="text-slate-500 dark:text-slate-400"> ({seller.owner.email})</span>}
          </p>
          {seller.status === "SUSPENDED" && (
            <p className="mt-2 max-w-xl text-sm text-amber-900 dark:text-amber-200">
              Suspended {seller.suspendedAt ? fmtDate(seller.suspendedAt) : ""}. Reason: {seller.suspendedReason ?? "none recorded"}.
            </p>
          )}
          {seller.status === "CLOSED" && <p className="mt-2 text-sm text-slate-500 dark:text-slate-300">This seller is closed. Closing is final. {seller.suspendedAt ? "They were suspended when it closed, so nothing more is paid out." : "They still get payouts for finished orders."}</p>}
          {seller.status === "DRAFT" && <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">Only active sellers can be suspended.</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          {seller.status === "DRAFT" && can("ACTIVE") && <button type="button" className={primaryBtn} onClick={() => setDialog("activate")}>Make active</button>}
          {seller.status === "SUSPENDED" && can("ACTIVE") && <button type="button" className={primaryBtn} onClick={() => setDialog("reinstate")}>Reinstate</button>}
          {can("SUSPENDED") && <button type="button" className={quietBtn} onClick={() => setDialog("suspend")}>Suspend</button>}
          {can("CLOSED") && <button type="button" className={quietBtn} onClick={() => setDialog("close")}>Close account</button>}
        </div>
      </div>

      <ConfirmDialog open={dialog === "activate"} title={`Make ${seller.displayName} active?`} confirmLabel="Make active" busy={busy} error={error} onCancel={cancel} onConfirm={() => run({ status: "ACTIVE" }, "The seller is now active.")}>
        <p>An active seller can be suspended later if something goes wrong.</p>
      </ConfirmDialog>
      <ConfirmDialog open={dialog === "reinstate"} title={`Reinstate ${seller.displayName}?`} confirmLabel="Reinstate" busy={busy} error={error} onCancel={cancel} onConfirm={() => run({ status: "ACTIVE" }, "The seller is active again.")}>
        <p>The seller is active again. The suspension reason comes off this page but stays in the history.</p>
      </ConfirmDialog>
      <ConfirmDialog
        open={dialog === "suspend"}
        title={`Suspend ${seller.displayName}?`}
        confirmLabel="Suspend seller"
        tone="danger"
        busy={busy}
        error={error}
        confirmDisabled={reason.trim().length === 0}
        onCancel={cancel}
        onConfirm={() => run({ status: "SUSPENDED", suspendedReason: reason.trim() }, "The seller is suspended.")}
      >
        <p>Write down why. The reason shows on the seller and stays in their history.</p>
        <div>
          <label htmlFor="suspend-reason" className={labelCls}>Reason</label>
          <textarea id="suspend-reason" rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} className={inputCls} />
        </div>
      </ConfirmDialog>
      <ConfirmDialog open={dialog === "close"} title={`Close ${seller.displayName} for good?`} confirmLabel="Close account" tone="danger" busy={busy} error={error} onCancel={cancel} onConfirm={() => run({ status: "CLOSED" }, "The seller account is closed.")}>
        <p>Closing is final. A closed seller can't be reopened, and no one new can be added to the team.</p>
        <p>{seller.status === "SUSPENDED" ? "This seller is suspended, so money they're still owed won't be sent. To pay it, reinstate them before you close the account." : "They can't take new orders. We still pay them for finished ones once the payout wait is over and nothing is on hold."}</p>
      </ConfirmDialog>
    </section>
  );
}

function SetupPanel({ steps }: { steps: ChecklistStep[] }) {
  const current = nextStep(steps);
  return (
    <section aria-labelledby="setup-title" className={cardCls}>
      <h2 id="setup-title" className="font-display text-xl font-normal text-slate-900 dark:text-slate-100">Setup</h2>
      <p className="mt-1 text-sm text-slate-500 dark:text-slate-300">
        {current ? `${steps.filter((s) => s.done).length} of ${steps.length} steps done. The seller sees this same list.` : "Every step is done."}
      </p>
      <ol className="mt-3 divide-y divide-slate-100 dark:divide-slate-700" aria-label="Setup steps">
        {steps.map((s) => (
          <li key={s.key} aria-current={s.key === current?.key ? "step" : undefined} className="py-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-semibold text-slate-700 dark:text-slate-200">{STEP_TITLES[s.key]}</span>
              <StatusChip tone={s.done ? "ok" : isWaiting(s.code) ? "neutral" : "watch"}>{stepChip(s)}</StatusChip>
            </div>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">{stepText(s, "admin")}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}

function TestPanel({ seller, locked, onChanged }: { seller: Seller; locked: boolean; onChanged: (message: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function change() {
    setBusy(true);
    setError(null);
    const res = await apiRequest("/api/admin/market/sellers/" + encodeURIComponent(seller.id), { method: "PATCH", body: { isTest: !seller.isTest } });
    setBusy(false);
    if (res.ok) onChanged(seller.isTest ? "This is a real seller now." : "This is a test seller now.");
    else setError(res.error);
  }

  return (
    <section aria-labelledby="test-title" className={cardCls}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="test-title" className="font-display text-xl font-normal text-slate-900 dark:text-slate-100">{seller.isTest ? "Test seller" : "Real seller"}</h2>
          {seller.isTest && <TestBadge />}
        </div>
        <button type="button" onClick={change} disabled={busy || locked} aria-describedby="test-note" className={quietBtn}>
          {busy ? "Saving..." : seller.isTest ? "Change to a real seller" : "Mark as a test seller"}
        </button>
      </div>
      <p id="test-note" className="mt-1 text-sm text-slate-500 dark:text-slate-300">
        {locked ? "This seller already has money in the ledger, so this can't change." : "Test sellers get the same steps as everyone else, but money reports will leave them out. You can change this until their first ledger entry."}
      </p>
      {error && <p role="alert" className="mt-3 text-sm font-semibold text-red-700 dark:text-red-300">{error}</p>}
    </section>
  );
}

function ConnectPanel({ seller, onChecked }: { seller: Seller; onChecked: () => void }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const view = connectView(seller);
  const codes = requirementList(seller.stripeRequirementsDue);

  async function refresh() {
    setBusy(true);
    setMessage(null);
    const res = await apiRequest("/api/admin/market/sellers/" + encodeURIComponent(seller.id) + "/connect-refresh", { method: "POST", body: {} });
    setBusy(false);
    setMessage(res.ok ? { ok: true, text: "Checked with Stripe." } : { ok: false, text: res.error });
    onChecked();
  }

  const rowCls = "flex flex-wrap items-center justify-between gap-2 py-2.5";
  const dtCls = "text-sm font-semibold text-slate-700 dark:text-slate-200";
  return (
    <section aria-labelledby="connect-title" className={cardCls}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="connect-title" className="font-display text-xl font-normal text-slate-900 dark:text-slate-100">Stripe Connect</h2>
          {seller.stripeSimulated && <SimulatedBadge />}
        </div>
        <button type="button" onClick={refresh} disabled={busy || !seller.stripeAccountId} aria-describedby="connect-note" className={quietBtn}>{busy ? "Checking..." : "Refresh from Stripe"}</button>
      </div>
      <p id="connect-note" className="mt-1 text-sm text-slate-500 dark:text-slate-300">
        {!seller.stripeAccountId ? "The owner hasn't started Stripe setup, so there's nothing to check yet." : view.syncedAt ? `Last checked ${fmtDateTime(view.syncedAt)}.` : "Not checked yet."}
      </p>
      <dl className="mt-3 divide-y divide-slate-100 dark:divide-slate-700">
        <div className={rowCls}><dt className={dtCls}>Account</dt><dd className="break-all font-mono text-xs text-slate-700 dark:text-slate-200">{seller.stripeAccountId ?? "None"}</dd></div>
        <div className={rowCls}><dt className={dtCls}>Details</dt><dd>{seller.stripeDetailsSubmitted ? <StatusChip tone="ok">Submitted</StatusChip> : <StatusChip tone="neutral">Not submitted</StatusChip>}</dd></div>
        <div className={rowCls}><dt className={dtCls}>Payouts</dt><dd>{view.payoutsReady ? <StatusChip tone="ok">Ready</StatusChip> : <StatusChip tone="neutral">Not ready</StatusChip>}</dd></div>
        <div className="py-2.5">
          <dt className={dtCls}>Still needed by Stripe</dt>
          <dd className="mt-1 text-sm text-slate-600 dark:text-slate-300">
            {codes.length === 0 ? (seller.stripeAccountId ? "Nothing right now." : "Unknown until setup starts.") : <ul className="list-disc break-all pl-5 font-mono text-xs">{codes.map((c) => <li key={c}>{c}</li>)}</ul>}
          </dd>
        </div>
      </dl>
      {message && <p role={message.ok ? "status" : "alert"} className={`mt-3 text-sm font-semibold ${message.ok ? "text-green-800 dark:text-green-200" : "text-red-700 dark:text-red-300"}`}>{message.text}</p>}
    </section>
  );
}

function TermsPanel({ sellerId, isSuper, refreshKey }: { sellerId: string; isSuper: boolean; refreshKey: string }) {
  const { state, reload } = useApi<Resolved>("/api/admin/market/terms/resolve?sellerId=" + encodeURIComponent(sellerId) + "&k=" + encodeURIComponent(refreshKey));
  const sources = useMemo(() => (state.status === "ready" ? fieldSources(state.data.rows) : null), [state]);

  return (
    <section aria-labelledby="terms-title" className={cardCls}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 id="terms-title" className="font-display text-xl font-normal text-slate-900 dark:text-slate-100">Terms in effect now</h2>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-300">What applies to this seller today, and where each line comes from.</p>
        </div>
        {isSuper ? (
          <Link href={`/admin/market/terms?new=1&scope=SELLER&ref=${encodeURIComponent(sellerId)}`} className={quietBtn}>Add seller terms</Link>
        ) : (
          <button type="button" disabled className={quietBtn} aria-describedby="seller-terms-note">Add seller terms</button>
        )}
      </div>
      <div id="seller-terms-note" className="mt-1"><SuperAdminNote isSuper={isSuper} what="add terms" /></div>

      {state.status === "loading" && <div aria-busy="true" className="mt-4 h-40 rounded-lg bg-slate-100 motion-safe:animate-pulse dark:bg-slate-700" />}
      {state.status === "error" && state.code === "terms_not_configured" && (
        <div role="alert" className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100">
          <p className="font-semibold">{state.error}</p>
          <Link href="/admin/market/terms" className="mt-1 inline-block underline">Go to commercial terms</Link>
        </div>
      )}
      {state.status === "error" && state.code !== "terms_not_configured" && <div className="mt-4"><ErrorState message={state.error} onRetry={reload} /></div>}
      {state.status === "ready" && sources && (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-sm">
            <caption className="sr-only">Terms in effect for this seller</caption>
            <thead>
              <tr>
                <th scope="col" className={`${thCls} px-2`}>Term</th>
                <th scope="col" className={`${thCls} px-2`}>Value</th>
                <th scope="col" className={`${thCls} px-2`}>Comes from</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
              {FIELD_GROUPS.flatMap((g) => g.fields).map((d) => {
                const src = sources[d.key];
                return (
                  <tr key={d.key}>
                    <th scope="row" className="px-2 py-2 text-left font-semibold text-slate-700 dark:text-slate-200">{d.label}</th>
                    <td className="px-2 py-2 tabular-nums">{formatField(d, state.data.terms[d.key])}</td>
                    <td className="px-2 py-2 text-xs text-slate-500 dark:text-slate-400">
                      {src ? `${src.scope === "SELLER" ? "This seller" : src.scope === "GLOBAL" ? "Global terms" : scopeLabel(src.scope, src.scopeRef)}, version ${src.version}` : "Nothing sets this"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">Worked out {fmtDateTime(state.data.at)}.</p>
        </div>
      )}
    </section>
  );
}

function ProfilePanel({ seller, isSuper, onSaved }: { seller: Seller; isSuper: boolean; onSaved: () => void }) {
  const initial = useMemo(
    () => ({ displayName: seller.displayName, slug: seller.slug, tier: seller.tier as string, bio: seller.bio ?? "", logoUrl: seller.logoUrl ?? "", timezone: seller.timezone }),
    [seller.displayName, seller.slug, seller.tier, seller.bio, seller.logoUrl, seller.timezone],
  );
  const [form, setForm] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setForm(initial), [initial]);

  const dirty = (Object.keys(initial) as (keyof typeof initial)[]).some((k) => form[k] !== initial[k]);
  const set = (k: keyof typeof initial) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    // Send only what changed, so the history names the right fields.
    const body: Record<string, unknown> = {};
    if (form.displayName !== initial.displayName) body.displayName = form.displayName.trim();
    if (form.slug !== initial.slug) body.slug = form.slug.trim();
    if (form.tier !== initial.tier) body.tier = form.tier;
    if (form.bio !== initial.bio) body.bio = form.bio.trim() === "" ? null : form.bio.trim();
    if (form.logoUrl !== initial.logoUrl) body.logoUrl = form.logoUrl.trim() === "" ? null : form.logoUrl.trim();
    if (form.timezone !== initial.timezone) body.timezone = form.timezone.trim();
    const res = await apiRequest("/api/admin/market/sellers/" + seller.id, { method: "PATCH", body });
    setBusy(false);
    if (res.ok) onSaved();
    else setError(res.error);
  }

  return (
    <form onSubmit={save} className={`${cardCls} mx-auto max-w-3xl`} aria-labelledby="profile-title">
      <h2 id="profile-title" className="font-display text-xl font-normal text-slate-900 dark:text-slate-100">Profile</h2>
      <fieldset disabled={busy} className="mt-4 grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="p-name" className={labelCls}>Shop name</label>
          <input id="p-name" required maxLength={120} value={form.displayName} onChange={set("displayName")} className={inputCls} />
        </div>
        <div>
          <label htmlFor="p-slug" className={labelCls}>Web address</label>
          <input id="p-slug" required value={form.slug} onChange={(e) => setForm((f) => ({ ...f, slug: e.target.value.toLowerCase() }))} aria-describedby="p-slug-help" className={inputCls} />
          <p id="p-slug-help" className="mt-1 text-xs text-slate-500 dark:text-slate-400">Changing this breaks any links people saved to the old address.</p>
        </div>
        <div>
          <label htmlFor="p-tier" className={labelCls}>Tier</label>
          <select id="p-tier" value={form.tier} onChange={set("tier")} disabled={!isSuper} aria-describedby="p-tier-help" className={inputCls}>
            <option value="NEW">New</option>
            <option value="TRUSTED">Trusted</option>
            <option value="TOP">Top</option>
          </select>
          <p id="p-tier-help" className="mt-1 text-xs text-slate-500 dark:text-slate-400">{isSuper ? "The tier can change this seller's fees, how long they wait to be paid and what we hold back. If it's your own shop, ask another Super Admin." : "Only a Super Admin can change this."}</p>
        </div>
        <div>
          <label htmlFor="p-tz" className={labelCls}>Time zone</label>
          <input id="p-tz" required value={form.timezone} onChange={set("timezone")} placeholder="America/New_York" className={inputCls} />
        </div>
        <div className="sm:col-span-2">
          <label htmlFor="p-logo" className={labelCls}>Logo link</label>
          <input id="p-logo" type="url" value={form.logoUrl} onChange={set("logoUrl")} placeholder="https://" className={inputCls} />
        </div>
        <div className="sm:col-span-2">
          <label htmlFor="p-bio" className={labelCls}>About</label>
          <textarea id="p-bio" rows={4} maxLength={5000} value={form.bio} onChange={set("bio")} className={inputCls} />
        </div>
      </fieldset>
      {error && <p role="alert" className="mt-3 text-sm font-semibold text-red-700 dark:text-red-300">{error}</p>}
      <div className="mt-5 flex gap-2">
        <button type="submit" disabled={!dirty || busy} className={primaryBtn}>{busy ? "Saving..." : "Save profile"}</button>
        <button type="button" disabled={!dirty || busy} onClick={() => setForm(initial)} className={quietBtn}>Undo changes</button>
      </div>
    </form>
  );
}

function TeamPanel({ seller, onChanged }: { seller: Seller; onChanged: (message: string) => void }) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"MANAGER" | "STAFF">("STAFF");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Member | null>(null);
  const closed = seller.status === "CLOSED";

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await apiRequest("/api/admin/market/sellers/" + seller.id + "/members", { method: "POST", body: { email: email.trim(), role } });
    setBusy(false);
    if (res.ok) {
      setEmail("");
      onChanged("Team member added.");
    } else setError(res.error);
  }

  async function remove() {
    if (!removing) return;
    setBusy(true);
    setError(null);
    const res = await apiRequest("/api/admin/market/sellers/" + seller.id + "/members", { method: "DELETE", body: { memberId: removing.id } });
    setBusy(false);
    if (res.ok) {
      setRemoving(null);
      onChanged("Team member removed.");
    } else setError(res.error);
  }

  return (
    <section aria-labelledby="team-title" className={cardCls}>
      <h2 id="team-title" className="font-display text-xl font-normal text-slate-900 dark:text-slate-100">Team</h2>
      <p className="mt-1 text-sm text-slate-500 dark:text-slate-300">The owner is set when the seller is created. It can't be changed or removed here.</p>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full text-sm">
          <caption className="sr-only">Team members</caption>
          <thead className="border-b border-slate-100 dark:border-slate-700">
            <tr>
              <th scope="col" className={thCls}>Person</th>
              <th scope="col" className={thCls}>Role</th>
              <th scope="col" className={thCls}>Added</th>
              <th scope="col" className={thCls}><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
            {seller.members.map((m) => (
              <tr key={m.id}>
                <th scope="row" className={`${tdCls} text-left font-normal`}>
                  <span className="block font-semibold">{m.user.name ?? m.user.email}</span>
                  {m.user.name && <span className="block text-xs text-slate-500 dark:text-slate-400">{m.user.email}</span>}
                </th>
                <td className={tdCls}>{ROLE_TEXT[m.role]}</td>
                <td className={`${tdCls} whitespace-nowrap`}>{fmtDate(m.createdAt)}</td>
                <td className={`${tdCls} text-right`}>
                  {m.role !== "OWNER" && (
                    <button type="button" className={quietBtn} onClick={() => { setError(null); setRemoving(m); }} aria-label={`Remove ${m.user.name ?? m.user.email} from the team`}>
                      Remove
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <form onSubmit={add} className="mt-5 flex flex-wrap items-end gap-3 border-t border-slate-100 pt-4 dark:border-slate-700" aria-label="Add a team member">
        <div className="min-w-[14rem] flex-1">
          <label htmlFor="m-email" className={labelCls}>Add by email</label>
          <input id="m-email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} disabled={closed || busy} className={inputCls} />
        </div>
        <div>
          <label htmlFor="m-role" className={labelCls}>Role</label>
          <select id="m-role" value={role} onChange={(e) => setRole(e.target.value as "MANAGER" | "STAFF")} disabled={closed || busy} className={inputCls}>
            <option value="STAFF">Staff</option>
            <option value="MANAGER">Manager</option>
          </select>
        </div>
        <button type="submit" disabled={closed || busy} className={primaryBtn}>Add to team</button>
      </form>
      {closed && <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">This seller account is closed, so no one new can be added.</p>}
      {error && !removing && <p role="alert" className="mt-3 text-sm font-semibold text-red-700 dark:text-red-300">{error}</p>}

      <ConfirmDialog
        open={removing !== null}
        title={`Remove ${removing?.user.name ?? removing?.user.email ?? "this person"}?`}
        confirmLabel="Remove from team"
        tone="danger"
        busy={busy}
        error={error}
        onCancel={() => { setRemoving(null); setError(null); }}
        onConfirm={remove}
      >
        <p>They lose access to this seller right away. You can add them back later.</p>
      </ConfirmDialog>
    </section>
  );
}

function AuditPanel({ sellerId, refreshKey }: { sellerId: string; refreshKey: string }) {
  const [page, setPage] = useState(1);
  const { state, reload } = useApi<AuditResponse>(`/api/admin/market/sellers/${encodeURIComponent(sellerId)}/audit?page=${page}&k=${encodeURIComponent(refreshKey)}`);
  return (
    <section aria-labelledby="audit-title" className={cardCls}>
      <h2 id="audit-title" className="font-display text-xl font-normal text-slate-900 dark:text-slate-100">History</h2>
      <p className="mt-1 text-sm text-slate-500 dark:text-slate-300">Changes to this seller and to terms set just for them, newest first.</p>
      {state.status === "loading" && <div aria-busy="true" className="mt-4 h-24 rounded-lg bg-slate-100 motion-safe:animate-pulse dark:bg-slate-700" />}
      {state.status === "error" && <div className="mt-4"><ErrorState message={state.error} onRetry={reload} /></div>}
      {state.status === "ready" && state.data.entries.length === 0 && <p className="mt-4 text-sm text-slate-500 dark:text-slate-300">Nothing has been recorded for this seller yet.</p>}
      {state.status === "ready" && state.data.entries.length > 0 && (
        <>
          <ol className="mt-4 space-y-4 border-l-2 border-slate-200 pl-5 dark:border-slate-600" aria-label="Seller history">
            {state.data.entries.map((e) => {
              const d = describeAudit(e.action, e.metadata);
              return (
                <li key={e.id} className="relative">
                  <span aria-hidden="true" className="absolute -left-[1.6rem] top-1.5 h-2.5 w-2.5 rounded-full bg-navy dark:bg-sky-400" />
                  <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">{d.title}</p>
                  {d.detail && <p className="text-sm text-slate-600 dark:text-slate-300">{d.detail}</p>}
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    <time dateTime={e.createdAt}>{fmtDateTime(e.createdAt)}</time>
                    {e.actorEmail ? ` by ${e.actorEmail}` : ""}
                  </p>
                </li>
              );
            })}
          </ol>
          {state.data.total > state.data.pageSize && (
            <div className="mt-4 flex items-center gap-2 text-sm text-slate-500 dark:text-slate-300">
              <button type="button" className={quietBtn} disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Newer</button>
              <span>Page {state.data.page} of {Math.ceil(state.data.total / state.data.pageSize)}</span>
              <button type="button" className={quietBtn} disabled={page * state.data.pageSize >= state.data.total} onClick={() => setPage((p) => p + 1)}>Older</button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

AdminSellerPage.getLayout = (page) => <AdminLayout darkReady>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  const r = await loadMarketAdminBase(ctx);
  if ("redirect" in r) return { redirect: r.redirect };
  return { props: { ...r.base, sellerId: String(ctx.params?.id ?? "") } };
};

export default AdminSellerPage;
