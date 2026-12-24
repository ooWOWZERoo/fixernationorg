import Head from "next/head";
import Link from "next/link";
import { useRouter } from "next/router";
import { useEffect, useMemo, useState } from "react";
import type { GetServerSideProps } from "next";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { StatusChip, type Tone } from "@/components/dashboard/parts";
import {
  ConfirmDialog, EmptyState, ErrorState, MarketFlagBanner, MarketHeader, SuperAdminNote, apiRequest, cardCls, fmtDate, fmtDateTime,
  inputCls, labelCls, primaryBtn, quietBtn, tdCls, thCls, useApi,
} from "@/components/admin/market/ui";
import { loadMarketAdminBase, type MarketAdminBase } from "@/lib/market/admin-page";
import { MarketRuleError } from "@/lib/market/errors";
import { assertTermsInput, planSupersede, type TermsFields, type TermsRow, type TermsScopeName } from "@/lib/market/terms";
import {
  ALL_FIELDS, FIELD_BY_KEY, FIELD_GROUPS, OFFERED_SCOPES, SELLER_TIER_NAMES, VERSION_STATUS_TEXT, changedFields, currentRow,
  formFromRow, formatField, parseForm, scopeLabel, versionStatus, type FieldDef, type TermsForm, type VersionStatus,
} from "@/lib/market/terms-form";
import type { NextPageWithLayout } from "@/types/next";

type RowJson = TermsFields & {
  id: string;
  scope: TermsScopeName;
  scopeRef: string | null;
  version: number;
  effectiveFrom: string;
  effectiveTo: string | null;
  agreementVersion: number | null;
  note: string | null;
  createdAt: string;
};
type ListResponse = { terms: RowJson[]; total: number; page: number; pageSize: number; sellerNames: Record<string, string> };
type Row = Omit<RowJson, "effectiveFrom" | "effectiveTo"> & TermsRow;

const toRow = (r: RowJson): Row => ({ ...r, effectiveFrom: new Date(r.effectiveFrom), effectiveTo: r.effectiveTo ? new Date(r.effectiveTo) : null });

const SCOPE_TEXT: Record<string, string> = { GLOBAL: "Global", TIER: "Tier", SELLER: "One seller" };
const STATUS_TONE: Record<VersionStatus, Tone> = { scheduled: "watch", in_effect: "ok", ended: "neutral", cancelled: "neutral" };

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
const groupKey = (scope: string, ref: string | null) => scope + "|" + (ref ?? "");

const AdminTermsPage: NextPageWithLayout<MarketAdminBase> = ({ market, isSuper }) => {
  const router = useRouter();
  const page = Math.max(1, Number(one(router.query.page)) || 1);
  const composing = one(router.query.new) === "1";
  const scopeParam = one(router.query.scope);
  const refParam = one(router.query.ref);
  const [notice, setNotice] = useState<string | null>(null);

  const list = useApi<ListResponse>(router.isReady ? "/api/admin/market/terms?page=" + page : null);
  const [now] = useState(() => new Date());

  const rows = useMemo(() => (list.state.status === "ready" ? list.state.data.terms.map(toRow) : []), [list.state]);
  const sellerNames = list.state.status === "ready" ? list.state.data.sellerNames : {};

  const groups = useMemo(() => {
    const map = new Map<string, Row[]>();
    for (const r of rows) {
      const k = groupKey(r.scope, r.scopeRef);
      map.set(k, [...(map.get(k) ?? []), r].sort((a, b) => b.version - a.version));
    }
    const order = (s: string) => ["GLOBAL", "TIER", "SELLER"].indexOf(s);
    return [...map.entries()].sort(([ka, a], [kb, b]) => order(a[0].scope) - order(b[0].scope) || ka.localeCompare(kb));
  }, [rows]);

  const globalRows = groups.find(([, g]) => g[0].scope === "GLOBAL")?.[1] ?? [];
  const globalNow = currentRow(globalRows, now);

  function go(query: Record<string, string>) {
    router.replace({ pathname: router.pathname, query }, undefined, { shallow: true });
  }

  const scope: TermsScopeName = OFFERED_SCOPES.includes(scopeParam as TermsScopeName) ? (scopeParam as TermsScopeName) : "GLOBAL";

  return (
    <div>
      <Head><title>Commercial terms | Admin</title></Head>
      <MarketFlagBanner market={market} />
      <MarketHeader
        current="/admin/market/terms"
        title="Commercial terms"
        intro="The fees and timing that apply to sales. Terms can be set for everyone, for a tier, or for one seller. A narrower setting wins over a wider one, field by field."
        actions={
          <div className="flex flex-col items-end gap-1">
            <button
              type="button"
              className={primaryBtn}
              disabled={!isSuper}
              aria-describedby="terms-super-note"
              aria-expanded={composing}
              onClick={() => (composing ? go({}) : go({ new: "1", scope: "GLOBAL" }))}
            >
              {composing ? "Close" : "New version"}
            </button>
            <div id="terms-super-note"><SuperAdminNote isSuper={isSuper} what="add a terms version" /></div>
          </div>
        }
      />

      <div aria-live="polite">{notice && <p className="mb-4 rounded-lg bg-green-50 px-4 py-2 text-sm font-semibold text-green-900 dark:bg-green-950 dark:text-green-100">{notice}</p>}</div>

      {list.state.status === "error" && <ErrorState message={list.state.error} onRetry={list.reload} />}

      {list.state.status === "loading" && (
        <div aria-busy="true" className="space-y-4">
          <div className="h-32 rounded-2xl bg-slate-200 motion-safe:animate-pulse dark:bg-slate-800" />
          <div className="h-48 rounded-xl bg-slate-200 motion-safe:animate-pulse dark:bg-slate-800" />
        </div>
      )}

      {list.state.status === "ready" && (
        <>
          <section aria-labelledby="hero-title" className="mb-6 rounded-2xl bg-navy p-6 text-white dark:bg-navy-dark dark:ring-1 dark:ring-white/10">
            <p className="text-xs font-extrabold uppercase tracking-wider text-amber">In effect for everyone</p>
            {globalNow && versionStatus(globalNow, now) === "in_effect" ? (
              <>
                <h2 id="hero-title" className="mt-1 font-display text-2xl font-normal">Global terms, version {globalNow.version}</h2>
                <dl className="mt-3 flex flex-wrap gap-x-8 gap-y-2 text-sm">
                  {(["takeRateBps", "processingPaidBy", "payoutDelayDays", "returnWindowDays"] as const).map((k) => (
                    <div key={k}>
                      <dt className="text-white/70">{FIELD_BY_KEY[k].label}</dt>
                      <dd className="text-lg font-bold tabular-nums">{formatField(FIELD_BY_KEY[k], globalNow[k])}</dd>
                    </div>
                  ))}
                </dl>
                <p className="mt-3 text-xs text-white/70">Since {fmtDate(globalNow.effectiveFrom)}.</p>
              </>
            ) : (
              <>
                <h2 id="hero-title" className="mt-1 font-display text-2xl font-normal">No global terms are in effect</h2>
                <p className="mt-1 text-sm text-white/80">Fees are never guessed. A Super Admin needs to add global terms before anything can be sold.</p>
              </>
            )}
          </section>

          {composing && isSuper && (
            <NewVersion
              key={groupKey(scope, scope === "GLOBAL" ? null : refParam || null) + ":" + list.state.data.terms.length}
              scope={scope}
              scopeRef={scope === "GLOBAL" ? null : refParam || null}
              rows={rows}
              sellerNames={sellerNames}
              now={now}
              onScope={(s) => go({ new: "1", scope: s })}
              onRef={(r) => go({ new: "1", scope, ref: r })}
              onCreated={(v) => {
                setNotice(`Version ${v} saved.`);
                go({});
                list.reload();
              }}
              onCancel={() => go({})}
            />
          )}

          {groups.length === 0 ? (
            <EmptyState title="No terms yet." action={isSuper ? <button type="button" className={primaryBtn} onClick={() => go({ new: "1", scope: "GLOBAL" })}>Add the global terms</button> : undefined}>
              {isSuper ? "Start with the global terms. Everything else builds on them." : "A Super Admin needs to add the global terms first."}
            </EmptyState>
          ) : (
            <div className="space-y-6">
              {groups.map(([key, g]) => (
                <Group
                  key={key}
                  rows={g}
                  now={now}
                  sellerName={g[0].scope === "SELLER" && g[0].scopeRef ? sellerNames[g[0].scopeRef] ?? null : null}
                  isSuper={isSuper}
                  onNew={() => go({ new: "1", scope: g[0].scope, ...(g[0].scopeRef ? { ref: g[0].scopeRef } : {}) })}
                />
              ))}
            </div>
          )}

          {list.state.data.total > list.state.data.pageSize && (
            <div className="mt-4 flex items-center gap-2 text-sm text-slate-500 dark:text-slate-300">
              <button type="button" className={quietBtn} disabled={page <= 1} onClick={() => go({ page: String(page - 1) })}>Previous</button>
              <span>Page {list.state.data.page} of {Math.ceil(list.state.data.total / list.state.data.pageSize)}</span>
              <button type="button" className={quietBtn} disabled={page * list.state.data.pageSize >= list.state.data.total} onClick={() => go({ page: String(page + 1) })}>Next</button>
            </div>
          )}
        </>
      )}
    </div>
  );
};

function Group({ rows, now, sellerName, isSuper, onNew }: { rows: Row[]; now: Date; sellerName: string | null; isSuper: boolean; onNew: () => void }) {
  const first = rows[0];
  const [open, setOpen] = useState<string | null>(null);
  const title = scopeLabel(first.scope, first.scopeRef, sellerName);
  return (
    <section aria-labelledby={"g-" + first.id} className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-5 py-4 dark:border-slate-700">
        <div>
          <h2 id={"g-" + first.id} className="text-base font-bold text-slate-900 dark:text-slate-100">
            {first.scope === "SELLER" && first.scopeRef ? <Link href={`/admin/market/sellers/${first.scopeRef}`} className="underline-offset-2 hover:underline">{title}</Link> : title}
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">{SCOPE_TEXT[first.scope] ?? first.scope} terms</p>
        </div>
        <button type="button" className={quietBtn} disabled={!isSuper} onClick={onNew}>New version</button>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <caption className="sr-only">Versions of the {title} terms</caption>
          <thead className="bg-slate-50 dark:bg-slate-900">
            <tr>
              <th scope="col" className={thCls}>Version</th>
              <th scope="col" className={thCls}>Status</th>
              <th scope="col" className={thCls}>Starts</th>
              <th scope="col" className={thCls}>Ends</th>
              <th scope="col" className={thCls}>Take rate</th>
              <th scope="col" className={thCls}>Payout delay</th>
              <th scope="col" className={thCls}><span className="sr-only">Details</span></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
            {rows.map((r, idx) => {
              const status = versionStatus(r, now);
              const isOpen = open === r.id;
              const previous = rows[idx + 1] ?? null;
              return (
                <RowBlock key={r.id} r={r} status={status} isOpen={isOpen} previous={previous} onToggle={() => setOpen(isOpen ? null : r.id)} />
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function RowBlock({ r, status, isOpen, previous, onToggle }: { r: Row; status: VersionStatus; isOpen: boolean; previous: Row | null; onToggle: () => void }) {
  const changes = changedFields(previous, r);
  return (
    <>
      <tr>
        <th scope="row" className={`${tdCls} text-left tabular-nums`}>v{r.version}</th>
        <td className={tdCls}><StatusChip tone={STATUS_TONE[status]}>{VERSION_STATUS_TEXT[status]}</StatusChip></td>
        <td className={`${tdCls} whitespace-nowrap`}>{fmtDateTime(r.effectiveFrom)}</td>
        <td className={`${tdCls} whitespace-nowrap`}>{r.effectiveTo ? fmtDateTime(r.effectiveTo) : "No end date"}</td>
        <td className={`${tdCls} tabular-nums`}>{formatField(FIELD_BY_KEY.takeRateBps, r.takeRateBps)}</td>
        <td className={`${tdCls} tabular-nums`}>{formatField(FIELD_BY_KEY.payoutDelayDays, r.payoutDelayDays)}</td>
        <td className={`${tdCls} text-right`}>
          <button type="button" className={quietBtn} aria-expanded={isOpen} aria-controls={"d-" + r.id} onClick={onToggle}>
            {isOpen ? "Hide" : "Details"}
          </button>
        </td>
      </tr>
      {isOpen && (
        <tr id={"d-" + r.id} className="bg-slate-50 dark:bg-slate-900/50">
          <td colSpan={7} className="px-5 py-4">
            <div className="grid gap-6 lg:grid-cols-2">
              <div>
                <h3 className="text-sm font-bold text-slate-800 dark:text-slate-100">Every setting in this version</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">"Not set" means this version leaves it to a wider scope.</p>
                <dl className="mt-2 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
                  {ALL_FIELDS.map((d) => (
                    <div key={d.key} className="contents">
                      <dt className="text-slate-600 dark:text-slate-300">{d.label}</dt>
                      <dd className="text-right font-semibold tabular-nums">{formatField(d, r[d.key])}</dd>
                    </div>
                  ))}
                </dl>
                {r.agreementVersion !== null && <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">Tied to seller agreement version {r.agreementVersion}.</p>}
                {r.note && <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">Note: {r.note}</p>}
              </div>
              <div>
                <h3 className="text-sm font-bold text-slate-800 dark:text-slate-100">{previous ? `What changed since version ${previous.version}` : "First version"}</h3>
                {!previous && <p className="mt-1 text-sm text-slate-500 dark:text-slate-300">There's nothing earlier to compare it with.</p>}
                {previous && changes.length === 0 && <p className="mt-1 text-sm text-slate-500 dark:text-slate-300">No settings changed. Only the dates or note differ.</p>}
                {previous && changes.length > 0 && (
                  <ul className="mt-2 space-y-1 text-sm">
                    {changes.map((c) => (
                      <li key={c.key}>
                        <span className="font-semibold">{c.label}:</span> {c.before} to {c.after}
                        {c.kind === "cleared" && <span className="text-amber-800 dark:text-amber-200"> (now inherits)</span>}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

function localToIso(value: string): string | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function NewVersion({
  scope, scopeRef, rows, sellerNames, now, onScope, onRef, onCreated, onCancel,
}: {
  scope: TermsScopeName;
  scopeRef: string | null;
  rows: Row[];
  sellerNames: Record<string, string>;
  now: Date;
  onScope: (s: TermsScopeName) => void;
  onRef: (r: string) => void;
  onCreated: (version: number) => void;
  onCancel: () => void;
}) {
  const sameScope = useMemo(() => rows.filter((r) => r.scope === scope && r.scopeRef === scopeRef), [rows, scope, scopeRef]);
  const base = useMemo(() => currentRow(sameScope, now), [sameScope, now]);
  const [form, setForm] = useState<TermsForm>(() => formFromRow(base));
  const [startMode, setStartMode] = useState<"now" | "later">("now");
  const [startAt, setStartAt] = useState("");
  const [endAt, setEndAt] = useState("");
  const [agreement, setAgreement] = useState<string>(base?.agreementVersion != null ? String(base.agreementVersion) : "");
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState<Partial<Record<string, string>>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [review, setReview] = useState<{ fields: TermsFields; effectiveFrom: Date; effectiveTo: Date | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const agreements = useApi<{ documents: { id: string; version: number; title: string; status: string }[] }>("/api/admin/market/documents?kind=SELLER_AGREEMENT");
  const usable = agreements.state.status === "ready" ? agreements.state.data.documents.filter((d) => d.status !== "DRAFT") : [];

  const needsRef = scope !== "GLOBAL" && !scopeRef;

  function prepare(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    const parsed = parseForm(form);
    if (!parsed.ok) {
      setErrors(parsed.errors);
      setFormError("Some boxes need a fix. They're marked below.");
      return;
    }
    setErrors({});
    const effectiveFrom = startMode === "now" ? new Date() : new Date(startAt);
    const effectiveTo = scope === "GLOBAL" || !endAt ? null : new Date(endAt);
    if (startMode === "later" && Number.isNaN(effectiveFrom.getTime())) return setFormError("Choose when the new version starts.");
    if (effectiveTo && Number.isNaN(effectiveTo.getTime())) return setFormError("Enter a valid end date.");
    try {
      // The same checks the server runs, so the message arrives before the save.
      assertTermsInput({ ...parsed.fields, scope, scopeRef, effectiveFrom, effectiveTo }, startMode === "now" ? effectiveFrom : new Date());
    } catch (err) {
      if (err instanceof MarketRuleError) return setFormError(err.message);
      throw err;
    }
    setReview({ fields: parsed.fields, effectiveFrom, effectiveTo });
  }

  async function save() {
    if (!review) return;
    setBusy(true);
    setSaveError(null);
    const res = await apiRequest<{ terms: { version: number } }>("/api/admin/market/terms", {
      method: "POST",
      body: {
        scope,
        scopeRef,
        ...review.fields,
        effectiveFrom: startMode === "now" ? null : localToIso(startAt),
        effectiveTo: review.effectiveTo ? review.effectiveTo.toISOString() : null,
        agreementVersion: agreement ? Number(agreement) : null,
        note: note.trim() === "" ? null : note.trim(),
      },
    });
    setBusy(false);
    if (res.ok) onCreated(res.data.terms.version);
    else setSaveError(res.error);
  }

  const setField = (key: string, value: string) => setForm((f) => ({ ...f, [key]: value }));
  const baseForm = formFromRow(base);

  // What saving would close, using the same planner the server uses.
  const closing = review ? planSupersede(sameScope, review.effectiveFrom) : [];
  const cancelled = closing.filter((c) => sameScope.find((r) => r.id === c.id && r.effectiveFrom.getTime() > now.getTime()));
  const clearing = review ? ALL_FIELDS.filter((d) => base && base[d.key] !== null && review.fields[d.key] === null) : [];

  return (
    <form onSubmit={prepare} className={`${cardCls} mx-auto mb-8 max-w-3xl`} aria-label="New terms version">
      <h2 className="font-display text-xl font-normal text-slate-900 dark:text-slate-100">New terms version</h2>
      <div className="mt-3 rounded-lg border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-950 dark:border-sky-800 dark:bg-sky-950 dark:text-sky-100" data-testid="inherit-note">
        <p className="font-semibold">A blank box means inherit.</p>
        <p className="mt-1">
          It does not keep the old value. A version is a full statement, so a box you leave empty hands that setting to the wider terms.
          {base ? ` The boxes below start filled in from version ${base.version}, so you only change what you mean to.` : " There's no earlier version here, so every box starts empty."}
        </p>
      </div>

      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="t-scope" className={labelCls}>Applies to</label>
          <select id="t-scope" value={scope} onChange={(e) => onScope(e.target.value as TermsScopeName)} className={inputCls}>
            {OFFERED_SCOPES.map((s) => <option key={s} value={s}>{s === "GLOBAL" ? "Everyone (global)" : s === "TIER" ? "A seller tier" : "One seller"}</option>)}
          </select>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Category and product terms come later, with the catalog.</p>
        </div>
        {scope === "TIER" && (
          <div>
            <label htmlFor="t-tier" className={labelCls}>Tier</label>
            <select id="t-tier" value={scopeRef ?? ""} onChange={(e) => onRef(e.target.value)} className={inputCls}>
              <option value="">Choose a tier</option>
              {SELLER_TIER_NAMES.map((t) => <option key={t} value={t}>{t.charAt(0) + t.slice(1).toLowerCase()}</option>)}
            </select>
          </div>
        )}
        {scope === "SELLER" && <SellerPicker value={scopeRef} knownName={scopeRef ? sellerNames[scopeRef] : undefined} onPick={onRef} />}
      </div>

      {needsRef ? (
        <p className="mt-5 text-sm text-slate-500 dark:text-slate-300">Choose who these terms apply to and the settings will appear.</p>
      ) : (
        <>
          <div className="mt-5 space-y-6">
            {FIELD_GROUPS.map((g) => (
              <fieldset key={g.title}>
                <legend className="text-sm font-bold text-slate-800 dark:text-slate-100">{g.title}</legend>
                <div className="mt-2 grid gap-4 sm:grid-cols-2">
                  {g.fields.map((d) => (
                    <TermsField
                      key={d.key}
                      d={d}
                      value={form[d.key]}
                      original={baseForm[d.key]}
                      scope={scope}
                      baseValue={base ? base[d.key] : null}
                      error={errors[d.key]}
                      onChange={(v) => setField(d.key, v)}
                    />
                  ))}
                </div>
              </fieldset>
            ))}
          </div>

          <fieldset className="mt-6">
            <legend className="text-sm font-bold text-slate-800 dark:text-slate-100">When it starts</legend>
            <div className="mt-2 flex flex-wrap gap-4 text-sm">
              <label className="flex items-center gap-2"><input type="radio" name="start" checked={startMode === "now"} onChange={() => setStartMode("now")} /> Right away</label>
              <label className="flex items-center gap-2"><input type="radio" name="start" checked={startMode === "later"} onChange={() => setStartMode("later")} /> At a set time</label>
            </div>
            {startMode === "later" && (
              <div className="mt-3 max-w-xs">
                <label htmlFor="t-start" className={labelCls}>Start date and time</label>
                <input id="t-start" type="datetime-local" required value={startAt} onChange={(e) => setStartAt(e.target.value)} className={inputCls} />
              </div>
            )}
            <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
              Terms can't start in the past. The new version takes over from its start time, and it closes the version in effect then. Any version scheduled to start later is cancelled.
            </p>
            {scope !== "GLOBAL" && (
              <div className="mt-3 max-w-xs">
                <label htmlFor="t-end" className={labelCls}>End date and time (optional)</label>
                <input id="t-end" type="datetime-local" value={endAt} onChange={(e) => setEndAt(e.target.value)} className={inputCls} />
              </div>
            )}
            {scope === "GLOBAL" && <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">Global terms have no end date. Add a new version to change them.</p>}
          </fieldset>

          <div className="mt-6 grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="t-agreement" className={labelCls}>Seller agreement version</label>
              <select id="t-agreement" value={agreement} onChange={(e) => setAgreement(e.target.value)} className={inputCls}>
                <option value="">Not tied to one</option>
                {usable.map((d) => <option key={d.id} value={d.version}>Version {d.version}{d.status === "RETIRED" ? " (replaced)" : ""}</option>)}
              </select>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Only published versions are listed.</p>
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="t-note" className={labelCls}>Note (optional)</label>
              <input id="t-note" maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why this version exists" className={inputCls} />
            </div>
          </div>

          {formError && <p role="alert" className="mt-4 text-sm font-semibold text-red-700 dark:text-red-300">{formError}</p>}
          <div className="mt-5 flex gap-2">
            <button type="submit" className={primaryBtn}>Review and save</button>
            <button type="button" className={quietBtn} onClick={onCancel}>Cancel</button>
          </div>
        </>
      )}

      <ConfirmDialog
        open={review !== null}
        title="Save this terms version?"
        confirmLabel="Save version"
        busy={busy}
        error={saveError}
        onCancel={() => { setReview(null); setSaveError(null); }}
        onConfirm={save}
      >
        {review && (
          <>
            <p>
              {scopeLabel(scope, scopeRef, scopeRef ? sellerNames[scopeRef] : null)}: this becomes version {sameScope.reduce((m, r) => Math.max(m, r.version), 0) + 1}.
              {" "}It starts {startMode === "now" ? "right away" : fmtDateTime(review.effectiveFrom)}.
            </p>
            {clearing.length > 0 && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100" data-testid="inherit-warning">
                <p className="font-semibold">These boxes are empty, so they will inherit:</p>
                <ul className="mt-1 list-disc pl-5">{clearing.map((d) => <li key={d.key}>{d.label} (was {formatField(d, base ? base[d.key] : null)})</li>)}</ul>
              </div>
            )}
            {closing.length > 0 && (
              <ul className="list-disc pl-5">
                {closing.map((c) => (
                  <li key={c.id}>
                    {cancelled.some((x) => x.id === c.id) ? `Version ${c.version} was scheduled for later and is cancelled.` : `Version ${c.version} ends ${fmtDateTime(c.effectiveTo)}.`}
                  </li>
                ))}
              </ul>
            )}
            <p>A saved version can't be edited. Fixing a mistake means adding another version.</p>
          </>
        )}
      </ConfirmDialog>
    </form>
  );
}

function TermsField({
  d, value, original, scope, baseValue, error, onChange,
}: {
  d: FieldDef;
  value: string;
  original: string;
  scope: TermsScopeName;
  baseValue: TermsFields[keyof TermsFields];
  error?: string;
  onChange: (v: string) => void;
}) {
  const id = "tf-" + d.key;
  const blank = value.trim() === "";
  const changed = value !== original;
  const suffix = d.kind === "percent" ? "%" : d.kind === "dollars" ? "$" : d.kind === "days" ? "days" : "";
  return (
    <div>
      <label htmlFor={id} className={labelCls}>{d.label}</label>
      <div className="flex items-center gap-2">
        {d.kind === "payer" ? (
          <select id={id} value={value} onChange={(e) => onChange(e.target.value)} aria-describedby={id + "-h"} aria-invalid={Boolean(error)} className={inputCls}>
            <option value="">Inherit</option>
            <option value="SELLER">Seller</option>
            <option value="PLATFORM">Platform</option>
          </select>
        ) : (
          <>
            {d.kind === "dollars" && <span aria-hidden="true" className="text-sm text-slate-500">$</span>}
            <input id={id} inputMode="decimal" value={value} onChange={(e) => onChange(e.target.value)} placeholder="Inherit" aria-describedby={id + "-h"} aria-invalid={Boolean(error)} className={inputCls} />
            {d.kind !== "dollars" && <span aria-hidden="true" className="text-sm text-slate-500">{suffix}</span>}
          </>
        )}
      </div>
      <p id={id + "-h"} className="mt-1 text-xs text-slate-500 dark:text-slate-400">
        {d.help}
        {d.storedOnly ? " Saved only for now." : ""}
        {blank && (
          <span className="font-semibold text-sky-800 dark:text-sky-200">
            {" "}{scope === "GLOBAL" ? " Not set." : " Inherits from wider terms."}
          </span>
        )}
        {changed && baseValue !== null && <span className="text-amber-800 dark:text-amber-200">{` Was ${formatField(d, baseValue)}.`}</span>}
      </p>
      {error && <p role="alert" className="mt-1 text-xs font-semibold text-red-700 dark:text-red-300">{error}</p>}
    </div>
  );
}

function SellerPicker({ value, knownName, onPick }: { value: string | null; knownName?: string; onPick: (id: string) => void }) {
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
      <label htmlFor="t-seller" className={labelCls}>Seller</label>
      {value ? (
        <p className="flex items-center gap-2 text-sm">
          <span className="font-semibold" data-testid="picked-seller">{name ?? "Loading..."}</span>
          <button type="button" className={quietBtn} onClick={() => onPick("")}>Change</button>
        </p>
      ) : (
        <>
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

AdminTermsPage.getLayout = (page) => <AdminLayout darkReady>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps<MarketAdminBase> = async (ctx) => {
  const r = await loadMarketAdminBase(ctx);
  if ("redirect" in r) return { redirect: r.redirect };
  return { props: r.base };
};

export default AdminTermsPage;
