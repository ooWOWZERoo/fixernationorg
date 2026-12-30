import Head from "next/head";
import { useRouter } from "next/router";
import { useEffect, useMemo, useState } from "react";
import type { GetServerSideProps } from "next";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { StatusChip, type Tone } from "@/components/dashboard/parts";
import { DocValuesForm } from "@/components/admin/market/DocValuesForm";
import {
  ConfirmDialog, DraftBadge, EmptyState, ErrorState, MarketFlagBanner, MarketHeader, SkeletonRows, SuperAdminNote, apiRequest,
  cardCls, fmtDate, fmtDateTime, inputCls, labelCls, primaryBtn, quietBtn, tdCls, thCls, useApi,
} from "@/components/admin/market/ui";
import { loadMarketAdminBase, type MarketAdminBase } from "@/lib/market/admin-page";
import { DOC_KINDS, DOC_NAMES, type DocName, type DocValueState } from "@/lib/market/doc-values-core";
import { isDraftLabelled } from "@/lib/market/draft-label";
import { diffLines, diffSummary } from "@/lib/market/text-diff";
import type { NextPageWithLayout } from "@/types/next";

type Kind = DocName;
type Status = "DRAFT" | "PUBLISHED" | "RETIRED";
type DocRow = {
  id: string;
  kind: Kind;
  version: number;
  title: string;
  status: Status;
  publishedAt: string | null;
  createdAt: string;
  draftLabelled: boolean;
  _count: { acceptances: number };
};
type DocFull = DocRow & { body: string; bodyHash: string };

const NOUNS: Record<Kind, string> = {
  SELLER_AGREEMENT: "seller agreement", BUYER_TERMS: "buyer terms", BUYER_PROTECTION: "buyer protection", PROHIBITED_ITEMS: "Prohibited Items Policy",
};
const KINDS = DOC_KINDS.map((value) => ({ value, label: DOC_NAMES[value], noun: NOUNS[value] }));
const STATUS_TONE: Record<Status, Tone> = { DRAFT: "watch", PUBLISHED: "ok", RETIRED: "neutral" };
const STATUS_TEXT: Record<Status, string> = { DRAFT: "Draft", PUBLISHED: "Published", RETIRED: "Replaced" };

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

const AdminDocumentsPage: NextPageWithLayout<MarketAdminBase> = ({ market, isSuper }) => {
  const router = useRouter();
  const kind: Kind = KINDS.find((k) => k.value === one(router.query.kind))?.value ?? "SELLER_AGREEMENT";
  const selectedId = one(router.query.id);
  const composing = one(router.query.new) === "1";
  const noun = KINDS.find((k) => k.value === kind)?.noun ?? "document";

  const list = useApi<{ documents: DocRow[] }>(router.isReady ? "/api/admin/market/documents?kind=" + kind : null);
  const values = useApi<{ values: DocValueState[]; canEdit: boolean }>("/api/admin/market/doc-values");
  const [notice, setNotice] = useState<string | null>(null);
  const [publishing, setPublishing] = useState<DocRow | null>(null);
  const [publishBusy, setPublishBusy] = useState(false);
  const [publishError, setPublishError] = useState<string | null>(null);

  function go(query: Record<string, string>) {
    router.replace({ pathname: router.pathname, query }, undefined, { shallow: true });
  }

  // Left and right arrows move between the tabs, Home and End jump to the first and last.
  function onTabKey(e: React.KeyboardEvent, index: number) {
    const last = KINDS.length - 1;
    const next = { ArrowRight: index === last ? 0 : index + 1, ArrowLeft: index === 0 ? last : index - 1, Home: 0, End: last }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    document.getElementById("doc-tab-" + KINDS[next].value)?.focus();
    if (next !== index) go({ kind: KINDS[next].value });
  }

  const docs = list.state.status === "ready" ? list.state.data.documents : [];
  const published = docs.find((d) => d.status === "PUBLISHED") ?? null;
  const selected = docs.find((d) => d.id === selectedId) ?? null;
  const previous = selected ? docs.filter((d) => d.version < selected.version).sort((a, b) => b.version - a.version)[0] ?? null : null;

  return (
    <div>
      <Head><title>Agreements | Admin</title></Head>
      <MarketFlagBanner market={market} />
      <MarketHeader
        current="/admin/market/documents"
        title="Agreements"
        intro="The seller agreement, buyer terms, buyer protection page and Prohibited Items Policy. A published version never changes: a new wording is a new version."
        actions={
          <button type="button" className={primaryBtn} aria-expanded={composing} onClick={() => go(composing ? { kind } : { kind, new: "1" })}>
            {composing ? "Close" : "Write a new version"}
          </button>
        }
      />

      {values.state.status === "error" && <div className="mb-6"><ErrorState message={values.state.error} onRetry={values.reload} /></div>}
      {values.state.status === "loading" && <div aria-busy="true" className="mb-6 h-28 rounded-xl bg-slate-100 motion-safe:animate-pulse dark:bg-slate-800" />}
      {values.state.status === "ready" && <DocValuesForm initial={values.state.data.values} canEdit={isSuper && values.state.data.canEdit} />}

      <div role="tablist" aria-label="Document type" className="mb-5 flex flex-wrap gap-1 border-b border-slate-200 dark:border-slate-700">
        {KINDS.map((k, i) => (
          <button
            key={k.value}
            id={"doc-tab-" + k.value}
            role="tab"
            type="button"
            aria-selected={kind === k.value}
            aria-controls="doc-panel"
            tabIndex={kind === k.value ? 0 : -1}
            onKeyDown={(e) => onTabKey(e, i)}
            onClick={() => go({ kind: k.value })}
            className={`-mb-px border-b-2 px-4 py-2 text-sm font-bold ${kind === k.value ? "border-navy text-navy dark:border-sky-400 dark:text-sky-200" : "border-transparent text-slate-500 hover:text-slate-800 dark:text-slate-300 dark:hover:text-white"}`}
          >
            {k.label}
          </button>
        ))}
      </div>

      <div role="tabpanel" id="doc-panel" aria-labelledby={"doc-tab-" + kind} tabIndex={0}>
      <div aria-live="polite">{notice && <p className="mb-4 rounded-lg bg-green-50 px-4 py-2 text-sm font-semibold text-green-900 dark:bg-green-950 dark:text-green-100">{notice}</p>}</div>

      {composing && (
        <Composer
          kind={kind}
          latest={docs[0] ?? null}
          onCreated={(doc) => {
            setNotice(`Saved as a draft: version ${doc.version}. Nothing is live until it's published.`);
            list.reload();
            go({ kind: doc.kind, id: doc.id });
          }}
          onCancel={() => go({ kind })}
        />
      )}

      {list.state.status === "error" && <ErrorState message={list.state.error} onRetry={list.reload} />}

      {list.state.status === "ready" && (
        <section aria-labelledby="live-title" className="mb-6 rounded-2xl bg-navy p-6 text-white dark:bg-navy-dark dark:ring-1 dark:ring-white/10">
          <p className="text-xs font-extrabold uppercase tracking-wider text-amber">Live now</p>
          {published ? (
            <>
              <h2 id="live-title" className="mt-1 font-display text-2xl font-normal">{published.title}</h2>
              <p className="mt-1 text-sm text-white/80">
                Version {published.version}, published {fmtDate(published.publishedAt)}. Accepted {published._count.acceptances} {published._count.acceptances === 1 ? "time" : "times"}.
              </p>
              {published.draftLabelled && <div className="mt-3"><DraftBadge /></div>}
            </>
          ) : (
            <>
              <h2 id="live-title" className="mt-1 font-display text-2xl font-normal">No published {noun} yet</h2>
              <p className="mt-1 text-sm text-white/80">Write a version, then a Super Admin can publish it.</p>
            </>
          )}
        </section>
      )}

      {list.state.status === "ready" && docs.length === 0 && !composing && (
        <EmptyState title={`No ${noun} versions yet.`} action={<button type="button" className={primaryBtn} onClick={() => go({ kind, new: "1" })}>Write the first version</button>}>
          Versions you save start as drafts. A draft can be read here but isn't shown to anyone.
        </EmptyState>
      )}

      {(list.state.status === "loading" || docs.length > 0) && (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800" aria-busy={list.state.status === "loading"}>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <caption className="sr-only">Versions of the {noun}</caption>
              <thead className="border-b border-slate-100 bg-slate-50 dark:border-slate-700 dark:bg-slate-900">
                <tr>
                  <th scope="col" className={thCls}>Version</th>
                  <th scope="col" className={thCls}>Title</th>
                  <th scope="col" className={thCls}>Status</th>
                  <th scope="col" className={thCls}>Published</th>
                  <th scope="col" className={thCls}>Accepted</th>
                  <th scope="col" className={thCls}><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              {list.state.status === "loading" ? (
                <SkeletonRows rows={3} cols={6} />
              ) : (
                <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
                  {docs.map((d) => (
                    <tr key={d.id} className={d.id === selectedId ? "bg-sky-50 dark:bg-slate-900/60" : ""}>
                      <th scope="row" className={`${tdCls} text-left tabular-nums`}>v{d.version}</th>
                      <td className={tdCls}>
                        <span className="block font-semibold">{d.title}</span>
                        {d.draftLabelled && <span className="mt-1 inline-block"><DraftBadge /></span>}
                      </td>
                      <td className={tdCls}><StatusChip tone={STATUS_TONE[d.status]}>{STATUS_TEXT[d.status]}</StatusChip></td>
                      <td className={`${tdCls} whitespace-nowrap`}>{d.publishedAt ? fmtDate(d.publishedAt) : "Not yet"}</td>
                      <td className={`${tdCls} tabular-nums`}>{d._count.acceptances}</td>
                      <td className={`${tdCls} text-right`}>
                        <div className="flex flex-wrap justify-end gap-2">
                          <button type="button" className={quietBtn} aria-pressed={d.id === selectedId} onClick={() => go(d.id === selectedId ? { kind } : { kind, id: d.id })}>
                            {d.id === selectedId ? "Hide" : "Read"}
                          </button>
                          {d.status === "DRAFT" && (
                            <button type="button" className={primaryBtn} disabled={!isSuper} aria-describedby="publish-note" onClick={() => setPublishing(d)}>
                              Publish
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              )}
            </table>
          </div>
          {docs.some((d) => d.status === "DRAFT") && (
            <div id="publish-note" className="border-t border-slate-100 px-4 py-3 dark:border-slate-700">
              <SuperAdminNote isSuper={isSuper} what="publish a version" />
            </div>
          )}
        </div>
      )}

      {selected && <Reader doc={selected} previous={previous} />}
      </div>

      <ConfirmDialog
        open={publishing !== null}
        title={publishing ? `Publish version ${publishing.version}?` : "Publish"}
        confirmLabel="Publish this version"
        busy={publishBusy}
        error={publishError}
        onCancel={() => { setPublishing(null); setPublishError(null); }}
        onConfirm={async () => {
          if (!publishing) return;
          setPublishBusy(true);
          setPublishError(null);
          const res = await apiRequest<{ document: DocRow }>(`/api/admin/market/documents/${publishing.id}/publish`, { method: "POST" });
          setPublishBusy(false);
          if (res.ok) {
            setNotice(`Version ${publishing.version} is now published.`);
            setPublishing(null);
            list.reload();
          } else {
            setPublishError(res.error);
            list.reload();
          }
        }}
      >
        {publishing && (
          <>
            <p><span className="font-semibold">{publishing.title}</span></p>
            {publishing.draftLabelled && (
              <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 font-semibold text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100" data-testid="publish-draft-warning">
                This text is labelled &quot;DRAFT, not counsel reviewed&quot;. Make sure that's what you want to put live.
              </p>
            )}
            <p>The wording can't be edited once it's published. To change it later, you write a new version.</p>
            {published ? <p>Version {published.version} is live now and will be marked as replaced.</p> : <p>There's no published version right now, so this one goes live straight away.</p>}
          </>
        )}
      </ConfirmDialog>
    </div>
  );
};

function Reader({ doc, previous }: { doc: DocRow; previous: DocRow | null }) {
  const full = useApi<{ document: DocFull }>("/api/admin/market/documents?id=" + doc.id);
  const prevFull = useApi<{ document: DocFull }>(previous ? "/api/admin/market/documents?id=" + previous.id : null);
  const [compare, setCompare] = useState(false);

  const diff = useMemo(() => {
    if (!compare || full.state.status !== "ready" || prevFull.state.status !== "ready") return undefined;
    return diffLines(prevFull.state.data.document.body, full.state.data.document.body);
  }, [compare, full.state, prevFull.state]);

  return (
    <section aria-labelledby="reader-title" className={`${cardCls} mt-6`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="reader-title" className="font-display text-xl font-normal text-slate-900 dark:text-slate-100">{doc.title}</h2>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-300">Version {doc.version}, saved {fmtDateTime(doc.createdAt)}</p>
          {doc.draftLabelled && <div className="mt-2"><DraftBadge /></div>}
        </div>
        {previous ? (
          <label className="flex items-center gap-2 text-sm font-semibold text-slate-700 dark:text-slate-200">
            <input type="checkbox" checked={compare} onChange={(e) => setCompare(e.target.checked)} className="h-4 w-4 rounded border-slate-300" />
            Show what changed since version {previous.version}
          </label>
        ) : (
          <p className="text-sm text-slate-500 dark:text-slate-300">This is the first version, so there's nothing to compare it with.</p>
        )}
      </div>

      {full.state.status === "loading" && <div aria-busy="true" className="mt-4 h-40 rounded-lg bg-slate-100 motion-safe:animate-pulse dark:bg-slate-700" />}
      {full.state.status === "error" && <div className="mt-4"><ErrorState message={full.state.error} onRetry={full.reload} /></div>}

      {full.state.status === "ready" && !compare && (
        <pre tabIndex={0} aria-label="Document text" className="mt-4 max-h-[32rem] overflow-auto whitespace-pre-wrap rounded-lg bg-slate-50 p-4 font-sans text-sm leading-relaxed text-slate-800 dark:bg-slate-900 dark:text-slate-100">
          {full.state.data.document.body}
        </pre>
      )}

      {compare && (full.state.status === "loading" || prevFull.state.status === "loading") && <div aria-busy="true" className="mt-4 h-40 rounded-lg bg-slate-100 motion-safe:animate-pulse dark:bg-slate-700" />}
      {compare && prevFull.state.status === "error" && <div className="mt-4"><ErrorState message={prevFull.state.error} onRetry={prevFull.reload} /></div>}
      {compare && diff === null && <p className="mt-4 text-sm text-slate-500 dark:text-slate-300">These versions are too long to compare line by line here.</p>}
      {compare && diff && <DiffView lines={diff} />}
    </section>
  );
}

function DiffView({ lines }: { lines: NonNullable<ReturnType<typeof diffLines>> }) {
  const { added, removed } = diffSummary(lines);
  const [all, setAll] = useState(false);
  const changed = added + removed;
  // Long unchanged stretches are folded so the changes are easy to find.
  const shown = useMemo(() => {
    if (all) return lines.map((l, i) => ({ ...l, i }));
    return lines.map((l, i) => ({ ...l, i })).filter((l, idx, arr) => l.type !== "same" || arr.slice(Math.max(0, idx - 2), idx + 3).some((n) => n.type !== "same"));
  }, [lines, all]);
  return (
    <div className="mt-4">
      <p className="text-sm font-semibold text-slate-700 dark:text-slate-200" aria-live="polite">
        {changed === 0 ? "The wording is the same." : `${added} ${added === 1 ? "line" : "lines"} added, ${removed} removed.`}
      </p>
      {lines.length > shown.length && (
        <button type="button" className={`${quietBtn} mt-2`} onClick={() => setAll(true)}>Show the unchanged lines too</button>
      )}
      {changed > 0 && (
        <div className="mt-3 max-h-[32rem] overflow-auto rounded-lg border border-slate-200 dark:border-slate-700" role="region" aria-label="Changes between versions" tabIndex={0}>
          <table className="w-full text-sm">
            <tbody>
              {shown.map((l) => (
                <tr key={l.i} className={l.type === "added" ? "bg-green-50 dark:bg-green-950" : l.type === "removed" ? "bg-red-50 dark:bg-red-950" : ""}>
                  <td className="w-8 select-none px-2 py-0.5 text-center font-bold text-slate-600 dark:text-slate-300">
                    <span aria-hidden="true">{l.type === "added" ? "+" : l.type === "removed" ? "-" : ""}</span>
                    <span className="sr-only">{l.type === "added" ? "Added:" : l.type === "removed" ? "Removed:" : "Unchanged:"}</span>
                  </td>
                  <td className="whitespace-pre-wrap px-2 py-0.5 text-slate-800 dark:text-slate-100">{l.text || " "}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function Composer({ kind, latest, onCreated, onCancel }: { kind: Kind; latest: DocRow | null; onCreated: (doc: DocRow) => void; onCancel: () => void }) {
  const [chosen, setChosen] = useState<Kind>(kind);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setChosen(kind), [kind]);

  async function startFromLatest() {
    if (!latest) return;
    setBusy(true);
    setError(null);
    const res = await apiRequest<{ document: DocFull }>("/api/admin/market/documents?id=" + latest.id);
    setBusy(false);
    if (res.ok) {
      setTitle(res.data.document.title);
      setBody(res.data.document.body);
    } else setError(res.error);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await apiRequest<{ document: DocRow }>("/api/admin/market/documents", { method: "POST", body: { kind: chosen, title, body } });
    setBusy(false);
    if (res.ok) onCreated(res.data.document);
    else setError(res.error);
  }

  return (
    <form onSubmit={submit} className={`${cardCls} mx-auto mb-6 max-w-3xl`} aria-label="Write a new version">
      <h2 className="font-display text-xl font-normal text-slate-900 dark:text-slate-100">Write a new version</h2>
      <p className="mt-1 text-sm text-slate-500 dark:text-slate-300">It's saved as a draft. Any admin can save a draft, and a Super Admin publishes it.</p>
      <p className="mt-1 text-sm text-slate-500 dark:text-slate-300">Markers such as {"{{effectiveDate}}"} are replaced with the saved document values when you save. After that the wording is fixed, so changing a value later means saving a new draft from the text with the markers.</p>
      <div className="mt-4 grid gap-4">
        <div className="grid gap-4 sm:grid-cols-3">
          <div>
            <label htmlFor="d-kind" className={labelCls}>Document</label>
            <select id="d-kind" value={chosen} onChange={(e) => setChosen(e.target.value as Kind)} className={inputCls}>
              {KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
            </select>
          </div>
          <div className="sm:col-span-2">
            <label htmlFor="d-title" className={labelCls}>Title</label>
            <input id="d-title" required maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} className={inputCls} />
          </div>
        </div>
        <div>
          <div className="flex flex-wrap items-end justify-between gap-2">
            <label htmlFor="d-body" className={labelCls}>Text</label>
            {latest && chosen === kind && (
              <button type="button" className={`${quietBtn} mb-1`} onClick={startFromLatest} disabled={busy}>Start from version {latest.version}</button>
            )}
          </div>
          <textarea id="d-body" required rows={14} value={body} onChange={(e) => setBody(e.target.value)} className={`${inputCls} font-mono`} />
          {isDraftLabelled(body) && <div className="mt-2"><DraftBadge /></div>}
        </div>
      </div>
      {error && <p role="alert" className="mt-3 text-sm font-semibold text-red-700 dark:text-red-300">{error}</p>}
      <div className="mt-5 flex gap-2">
        <button type="submit" className={primaryBtn} disabled={busy}>{busy ? "Saving..." : "Save as draft"}</button>
        <button type="button" className={quietBtn} onClick={onCancel} disabled={busy}>Cancel</button>
      </div>
    </form>
  );
}

AdminDocumentsPage.getLayout = (page) => <AdminLayout darkReady>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps<MarketAdminBase> = async (ctx) => {
  const r = await loadMarketAdminBase(ctx);
  if ("redirect" in r) return { redirect: r.redirect };
  return { props: r.base };
};

export default AdminDocumentsPage;
