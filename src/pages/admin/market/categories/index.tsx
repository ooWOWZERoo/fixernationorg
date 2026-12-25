import Head from "next/head";
import Link from "next/link";
import { Fragment, useMemo, useState } from "react";
import type { GetServerSideProps } from "next";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { StatusChip } from "@/components/dashboard/parts";
import {
  ConfirmDialog, EmptyState, ErrorState, MarketFlagBanner, MarketHeader, SkeletonRows, SuperAdminNote, apiRequest, cardCls, dangerBtn, inputCls, labelCls,
  primaryBtn, quietBtn, tdCls, thCls, useApi,
} from "@/components/admin/market/ui";
import { loadMarketAdminBase, type MarketAdminBase } from "@/lib/market/admin-page";
import { MAX_CATEGORY_NAME, deleteProblem } from "@/lib/market/category-rules";
import type { NextPageWithLayout } from "@/types/next";

type Category = {
  id: string;
  slug: string;
  name: string;
  parentId: string | null;
  sortOrder: number;
  active: boolean;
  taxCode: string | null;
  requiresCredential: { kinds?: string[] } | null;
  listingCount: number;
  childCount: number;
};
type ListResponse = { categories: Category[] };

/** Top-level categories in order, each followed by its own subcategories. */
function arrange(all: Category[]): { top: Category; children: Category[] }[] {
  return all.filter((c) => c.parentId === null).map((top) => ({ top, children: all.filter((c) => c.parentId === top.id) }));
}

const AdminCategoriesPage: NextPageWithLayout<MarketAdminBase> = ({ market, isSuper }) => {
  const { state, reload } = useApi<ListResponse>("/api/admin/market/categories");
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [toggling, setToggling] = useState<Category | null>(null);
  const [deleting, setDeleting] = useState<Category | null>(null);
  const [busy, setBusy] = useState(false);

  const all = useMemo(() => (state.status === "ready" ? state.data.categories : []), [state]);
  const groups = useMemo(() => arrange(all), [all]);
  const topLevel = groups.map((g) => g.top);
  const openCount = all.filter((c) => c.active).length;

  async function call(url: string, init: { method: string; body?: unknown }, done: string): Promise<boolean> {
    setBusy(true);
    setError(null);
    const res = await apiRequest(url, init);
    setBusy(false);
    if (res.ok) {
      setNotice(done);
      reload();
      return true;
    }
    setError(res.error);
    return false;
  }

  async function move(siblings: Category[], index: number, by: -1 | 1) {
    const ids = siblings.map((c) => c.id);
    [ids[index], ids[index + by]] = [ids[index + by], ids[index]];
    await call("/api/admin/market/categories/reorder", { method: "POST", body: { parentId: siblings[0].parentId, ids } }, "Order saved.");
  }

  const renderRow = (c: Category, siblings: Category[], index: number, child: boolean) => {
    const delBlock = deleteProblem({ listingCount: c.listingCount, childCount: c.childCount, termsCount: 0 });
    return (
      <Fragment key={c.id}>
        <tr data-testid="category-row" className="hover:bg-slate-50 dark:hover:bg-slate-900/40">
          <th scope="row" className={`${tdCls} text-left font-normal ${child ? "pl-10" : ""}`}>
            <span className="font-bold text-slate-900 dark:text-slate-100">{c.name}</span>
            <span className="block text-xs text-slate-500 dark:text-slate-400">/{c.slug}</span>
          </th>
          <td className={tdCls}>{c.active ? <StatusChip tone="ok">Open</StatusChip> : <StatusChip tone="neutral">Off</StatusChip>}</td>
          <td className={`${tdCls} tabular-nums`}>{c.listingCount}</td>
          <td className={tdCls}>
            {c.taxCode ?? <span className="text-slate-500 dark:text-slate-400">None</span>}
            {(c.requiresCredential?.kinds?.length ?? 0) > 0 && <span className="mt-1 block text-xs text-slate-600 dark:text-slate-300">Needs {c.requiresCredential?.kinds?.map((k) => k.toLowerCase()).join(" and ")}</span>}
          </td>
          <td className={tdCls}>
            <div className="flex flex-wrap gap-1.5">
              <button type="button" className={quietBtn} disabled={busy || index === 0} aria-label={`Move ${c.name} up`} onClick={() => void move(siblings, index, -1)}>Up</button>
              <button type="button" className={quietBtn} disabled={busy || index === siblings.length - 1} aria-label={`Move ${c.name} down`} onClick={() => void move(siblings, index, 1)}>Down</button>
              <button type="button" className={quietBtn} aria-expanded={editing === c.id} onClick={() => setEditing(editing === c.id ? null : c.id)}>{editing === c.id ? "Close" : "Edit"}</button>
              <button type="button" className={quietBtn} disabled={busy} onClick={() => (c.active ? setToggling(c) : void call("/api/admin/market/categories/" + encodeURIComponent(c.id), { method: "PATCH", body: { active: true } }, `${c.name} is open again.`))}>
                {c.active ? "Turn off" : "Turn on"}
              </button>
              <button type="button" className={quietBtn} disabled={busy || delBlock !== null} title={delBlock ?? undefined} aria-label={`Delete ${c.name}`} onClick={() => setDeleting(c)}>Delete</button>
            </div>
            {delBlock && c.listingCount > 0 && <p className="mt-1 max-w-xs text-xs text-slate-500 dark:text-slate-400">Has listings, so it can only be turned off.</p>}
          </td>
        </tr>
        {editing === c.id && (
          <tr>
            <td colSpan={5} className="bg-slate-50 px-4 py-4 dark:bg-slate-900">
              <CategoryForm
                key={c.id}
                initial={c}
                parents={topLevel.filter((t) => t.id !== c.id)}
                canHaveParent={c.childCount === 0}
                isSuper={isSuper}
                busy={busy}
                submitLabel="Save changes"
                onCancel={() => setEditing(null)}
                onSubmit={async (body) => {
                  if (await call("/api/admin/market/categories/" + encodeURIComponent(c.id), { method: "PATCH", body }, "Saved.")) setEditing(null);
                }}
              />
            </td>
          </tr>
        )}
      </Fragment>
    );
  };

  return (
    <div>
      <Head><title>Categories | Admin</title></Head>
      <MarketFlagBanner market={market} />
      <MarketHeader
        current="/admin/market/categories"
        title="Categories"
        intro="How listings are grouped on Fixer Market. Categories can have one level of subcategories. Turning one off hides its listings from search without changing them."
        actions={<button type="button" className={primaryBtn} aria-expanded={adding} onClick={() => setAdding(!adding)}>{adding ? "Close" : "Add a category"}</button>}
      />

      <div aria-live="polite">{notice && <p className="mb-4 rounded-lg bg-green-50 px-4 py-2 text-sm font-semibold text-green-900 dark:bg-green-950 dark:text-green-100" data-testid="category-notice">{notice}</p>}</div>
      {error && <p role="alert" className="mb-4 rounded-lg bg-red-50 px-4 py-2 text-sm font-semibold text-red-900 dark:bg-red-950 dark:text-red-100" data-testid="category-error">{error}</p>}

      {adding && (
        <section className={`${cardCls} mx-auto mb-6 max-w-3xl`} aria-label="Add a category">
          <h2 className="font-display text-xl font-normal text-slate-900 dark:text-slate-100">Add a category</h2>
          <div className="mt-4">
            <CategoryForm
              parents={topLevel}
              canHaveParent
              isSuper={isSuper}
              busy={busy}
              submitLabel="Add category"
              onCancel={() => setAdding(false)}
              onSubmit={async (body) => {
                if (await call("/api/admin/market/categories", { method: "POST", body }, "Category added.")) setAdding(false);
              }}
            />
          </div>
        </section>
      )}

      {state.status === "error" && <ErrorState message={state.error} onRetry={reload} />}

      {state.status === "ready" && all.length === 0 && (
        <EmptyState title="No categories yet." action={<button type="button" className={primaryBtn} onClick={() => setAdding(true)}>Add the first one</button>}>
          Sellers pick a category when they write a listing, so add a few before anyone starts selling.
        </EmptyState>
      )}

      {(state.status === "loading" || (state.status === "ready" && all.length > 0)) && (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <caption className="sr-only">Categories{state.status === "ready" ? `, ${all.length} in total, ${openCount} open` : ""}</caption>
              <thead className="border-b border-slate-100 bg-slate-50 dark:border-slate-700 dark:bg-slate-900">
                <tr>
                  <th scope="col" className={thCls}>Category</th>
                  <th scope="col" className={thCls}>Status</th>
                  <th scope="col" className={thCls}>Listings</th>
                  <th scope="col" className={thCls}>Tax code</th>
                  <th scope="col" className={thCls}>Actions</th>
                </tr>
              </thead>
              {state.status === "loading" ? (
                <SkeletonRows rows={5} cols={5} />
              ) : (
                <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
                  {groups.map((g, i) => (
                    <Fragment key={g.top.id}>
                      {renderRow(g.top, topLevel, i, false)}
                      {g.children.map((c, j) => renderRow(c, g.children, j, true))}
                    </Fragment>
                  ))}
                </tbody>
              )}
            </table>
          </div>
          {state.status === "ready" && (
            <p className="border-t border-slate-100 px-4 py-3 text-sm text-slate-500 dark:border-slate-700 dark:text-slate-300">
              {all.length} {all.length === 1 ? "category" : "categories"}, {openCount} open. Looking for the review queue? <Link href="/admin/market/moderation" className="font-semibold text-navy underline dark:text-sky-200">Listing review</Link>.
            </p>
          )}
        </div>
      )}

      <ConfirmDialog
        open={toggling !== null}
        title={`Turn off "${toggling?.name ?? ""}"?`}
        confirmLabel="Turn it off"
        tone="danger"
        busy={busy}
        onCancel={() => setToggling(null)}
        onConfirm={async () => {
          if (toggling) await call("/api/admin/market/categories/" + encodeURIComponent(toggling.id), { method: "PATCH", body: { active: false } }, `${toggling.name} is off.`);
          setToggling(null);
        }}
      >
        <p>
          {toggling && toggling.listingCount > 0
            ? `Its ${toggling.listingCount} ${toggling.listingCount === 1 ? "listing drops" : "listings drop"} out of search. Nothing is changed or deleted, and they come back when you turn it on again.`
            : "Sellers won't be able to pick it. You can turn it back on any time."}
        </p>
        {toggling && toggling.childCount > 0 && <p>Its subcategories are hidden too while it's off.</p>}
      </ConfirmDialog>

      <ConfirmDialog
        open={deleting !== null}
        title={`Delete "${deleting?.name ?? ""}"?`}
        confirmLabel="Delete it"
        tone="danger"
        busy={busy}
        onCancel={() => setDeleting(null)}
        onConfirm={async () => {
          if (deleting) await call("/api/admin/market/categories/" + encodeURIComponent(deleting.id), { method: "DELETE" }, `${deleting.name} was deleted.`);
          setDeleting(null);
        }}
      >
        <p>It has no listings. This can't be undone.</p>
      </ConfirmDialog>
    </div>
  );
};

type FormBody = { name: string; slug?: string; parentId: string | null; taxCode?: string | null; requiresCredential?: ("LICENSE" | "INSURANCE")[] };

function CategoryForm({
  initial, parents, canHaveParent, isSuper, busy, submitLabel, onSubmit, onCancel,
}: {
  initial?: Category;
  parents: Category[];
  canHaveParent: boolean;
  isSuper: boolean;
  busy: boolean;
  submitLabel: string;
  onSubmit: (body: FormBody) => void | Promise<void>;
  onCancel: () => void;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [slug, setSlug] = useState(initial?.slug ?? "");
  const [parentId, setParentId] = useState(initial?.parentId ?? "");
  const [taxCode, setTaxCode] = useState(initial?.taxCode ?? "");
  const [needs, setNeeds] = useState<("LICENSE" | "INSURANCE")[]>((initial?.requiresCredential?.kinds ?? []).filter((k): k is "LICENSE" | "INSURANCE" => k === "LICENSE" || k === "INSURANCE"));
  const uid = initial?.id ?? "new";

  return (
    <form
      className="grid gap-4 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        const body: FormBody = { name: name.trim(), parentId: parentId === "" ? null : parentId };
        if (slug.trim() !== "") body.slug = slug.trim();
        // Only a Super Admin sends the tax code. The server refuses it from anyone else.
        if (isSuper && taxCode.trim() !== (initial?.taxCode ?? "")) body.taxCode = taxCode.trim() === "" ? null : taxCode.trim();
        const before = (initial?.requiresCredential?.kinds ?? []).slice().sort().join();
        if (isSuper && needs.slice().sort().join() !== before) body.requiresCredential = needs;
        void onSubmit(body);
      }}
    >
      <div>
        <label htmlFor={`cat-name-${uid}`} className={labelCls}>Name</label>
        <input id={`cat-name-${uid}`} required maxLength={MAX_CATEGORY_NAME} value={name} onChange={(e) => setName(e.target.value)} className={inputCls} />
      </div>
      <div>
        <label htmlFor={`cat-slug-${uid}`} className={labelCls}>Web address</label>
        <input id={`cat-slug-${uid}`} value={slug} onChange={(e) => setSlug(e.target.value.toLowerCase())} aria-describedby={`cat-slug-help-${uid}`} className={inputCls} />
        <p id={`cat-slug-help-${uid}`} className="mt-1 text-xs text-slate-500 dark:text-slate-400">{initial ? "Changing this changes the category's link." : "Leave blank and we'll make one from the name."}</p>
      </div>
      <div>
        <label htmlFor={`cat-parent-${uid}`} className={labelCls}>Sits under</label>
        <select id={`cat-parent-${uid}`} value={parentId} disabled={!canHaveParent} onChange={(e) => setParentId(e.target.value)} className={inputCls}>
          <option value="">Nothing (top level)</option>
          {parents.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        {!canHaveParent && <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">It has subcategories, so it stays at the top level.</p>}
      </div>
      <div>
        <label htmlFor={`cat-tax-${uid}`} className={labelCls}>Tax code</label>
        <input id={`cat-tax-${uid}`} value={taxCode} disabled={!isSuper} onChange={(e) => setTaxCode(e.target.value)} placeholder="txcd_10000000" aria-describedby={`cat-tax-help-${uid}`} className={`${inputCls} disabled:opacity-60`} />
        <div id={`cat-tax-help-${uid}`} className="mt-1 text-xs text-slate-500 dark:text-slate-400">
          {isSuper ? "The Stripe Tax code listings in this category start with. Leave it empty in a subcategory to use the parent's code." : <SuperAdminNote isSuper={isSuper} what="change a tax code" />}
        </div>
      </div>
      <fieldset className="sm:col-span-2" disabled={!isSuper}>
        <legend className={labelCls}>Sellers need a checked credential to list here</legend>
        <div className="flex flex-wrap gap-4">
          {(["LICENSE", "INSURANCE"] as const).map((k) => (
            <label key={k} className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={needs.includes(k)} onChange={(e) => setNeeds(e.target.checked ? [...needs, k] : needs.filter((x) => x !== k))} />
              <span>{k === "LICENSE" ? "License" : "Insurance"}</span>
            </label>
          ))}
        </div>
        <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
          {isSuper ? "Leave both off to add nothing. A subcategory also needs whatever the category above it needs. You can only turn on a type that's open under Policy. Live listings aren't hidden if a seller loses one; they show up under Credentials." : <SuperAdminNote isSuper={isSuper} what="change which credentials a category needs" />}
        </div>
      </fieldset>
      <div className="flex gap-2 sm:col-span-2">
        <button type="submit" disabled={busy || name.trim() === ""} className={primaryBtn}>{busy ? "Saving..." : submitLabel}</button>
        <button type="button" onClick={onCancel} disabled={busy} className={quietBtn}>Cancel</button>
      </div>
    </form>
  );
}

AdminCategoriesPage.getLayout = (page) => <AdminLayout darkReady>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps<MarketAdminBase> = async (ctx) => {
  const r = await loadMarketAdminBase(ctx);
  if ("redirect" in r) return { redirect: r.redirect };
  return { props: r.base };
};

export default AdminCategoriesPage;
