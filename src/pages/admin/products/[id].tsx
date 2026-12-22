import { useState } from "react";
import { useRouter } from "next/router";
import Link from "next/link";
import { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import type { Product, Price } from "@prisma/client";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { fetchBookFormats } from "@/lib/book-formats";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { ImageField } from "@/components/admin/ImageField";
import { ProductMediaSection, type ProductMediaRow } from "@/components/admin/ProductMediaSection";
import { BookFormatsSection, type BookFormatRow } from "@/components/admin/BookFormatsSection";
import type { NextPageWithLayout } from "@/types/next";

const TYPE_LABEL: Record<string, string> = {
  MEMBERSHIP: "Membership Plan",
  BOOK: "Book",
  DIGITAL: "Digital Download",
  PHYSICAL: "Physical Product",
};

const INTERVAL_LABEL: Record<string, string> = {
  MONTHLY: "Monthly",
  ANNUAL: "Annual",
  ONE_TIME: "One-Time",
};

const ROLE_OPTIONS = [
  { value: "", label: "None (non-membership)" },
  { value: "CONSUMER", label: "Consumer" },
  { value: "PROVIDER", label: "Service Provider" },
  { value: "AMBASSADOR", label: "Brand Ambassador" },
];

type ProductWithPrices = Product & { prices: Price[] };

interface Props {
  product: ProductWithPrices;
  bookFormats: BookFormatRow[];
  media: ProductMediaRow[];
}

const AdminProductEdit: NextPageWithLayout<Props> = ({ product, bookFormats, media }) => {
  const router = useRouter();

  const [form, setForm] = useState({
    name: product.name,
    slug: product.slug,
    description: product.description ?? "",
    features: product.features.join("\n"),
    imageUrl: product.imageUrl ?? "",
    active: product.active,
    sortOrder: String(product.sortOrder),
  });
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const [deleting, setDeleting] = useState(false);

  const [priceForm, setPriceForm] = useState({
    interval: "MONTHLY",
    amountDollars: "",
    membershipRole: "",
    trialDays: "",
    active: true,
  });
  const [addingPrice, setAddingPrice] = useState(false);
  const [priceError, setPriceError] = useState<string | null>(null);

  const [syncLoading, setSyncLoading] = useState(false);
  const [syncResult, setSyncResult] = useState<{ ok: boolean; text: string } | null>(null);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSaveError(null);
    setSaved(false);

    const payload = {
      name: form.name.trim(),
      slug: form.slug.trim(),
      description: form.description.trim() || null,
      features: form.features.split("\n").map((s) => s.trim()).filter(Boolean),
      imageUrl: form.imageUrl.trim() || null,
      active: form.active,
      sortOrder: parseInt(form.sortOrder, 10) || 0,
    };

    try {
      const res = await fetch(`/api/admin/products/${product.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        setSaveError(data.error ?? "Something went wrong.");
      } else {
        setSaved(true);
        setTimeout(() => setSaved(false), 2000);
      }
    } catch {
      setSaveError("Network error. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!confirm(`Delete "${product.name}"? This cannot be undone.`)) return;
    setDeleting(true);
    await fetch(`/api/admin/products/${product.id}`, { method: "DELETE" });
    await router.push("/admin/products");
  };

  const handleAddPrice = async (e: React.FormEvent) => {
    e.preventDefault();
    setAddingPrice(true);
    setPriceError(null);

    const amountCents = Math.round(parseFloat(priceForm.amountDollars) * 100);
    if (isNaN(amountCents)) {
      setPriceError("Amount must be a valid number.");
      setAddingPrice(false);
      return;
    }

    const payload = {
      interval: priceForm.interval,
      amount: amountCents,
      membershipRole: priceForm.membershipRole || null,
      trialDays: (priceForm.interval === "MONTHLY" || priceForm.interval === "ANNUAL") && priceForm.trialDays
        ? parseInt(priceForm.trialDays, 10)
        : null,
      active: priceForm.active,
    };

    try {
      const res = await fetch(`/api/admin/products/${product.id}/prices`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        setPriceError(data.error ?? "Something went wrong.");
        setAddingPrice(false);
        return;
      }
      router.reload();
    } catch {
      setPriceError("Network error.");
      setAddingPrice(false);
    }
  };

  const handleStripeSync = async () => {
    setSyncLoading(true);
    setSyncResult(null);
    try {
      const res = await fetch(`/api/admin/products/${product.id}/stripe-sync`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) {
        setSyncResult({ ok: false, text: data.error ?? "Sync failed." });
      } else {
        const priceCount = (data.syncedPrices ?? []).length;
        setSyncResult({ ok: true, text: `Synced. Stripe product: ${data.stripeProductId}. ${priceCount} price${priceCount !== 1 ? "s" : ""} synced.` });
      }
    } catch {
      setSyncResult({ ok: false, text: "Network error. Please try again." });
    } finally {
      setSyncLoading(false);
    }
  };

  const handleTogglePrice = async (priceId: string, active: boolean) => {
    if (!active && !confirm("Turn this price off? It stays on file for past orders but can't be used for new ones.")) return;
    const res = await fetch(`/api/admin/products/${product.id}/prices?priceId=${priceId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ active }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      alert(data.error ?? "Could not update the price.");
      return;
    }
    router.reload();
  };

  const handleRemovePrice = async (priceId: string) => {
    if (!confirm("Remove this price?")) return;
    await fetch(`/api/admin/products/${product.id}/prices?priceId=${priceId}`, {
      method: "DELETE",
    });
    router.reload();
  };

  return (
    <div className="mx-auto max-w-3xl">
      <div className="mb-6">
        <Link href="/admin/products" className="text-sm text-slate-500 no-underline hover:text-navy dark:text-slate-400 dark:hover:text-sky-300">
          ← Products
        </Link>
        <div className="mt-2 flex items-start justify-between">
          <div>
            <h1 className="text-2xl font-display font-normal text-slate-900 dark:text-slate-100">{product.name}</h1>
            <span className="mt-1 inline-flex rounded-full bg-navy/10 px-2.5 py-0.5 text-xs font-medium text-navy dark:text-sky-300">
              {TYPE_LABEL[product.type] ?? product.type}
            </span>
          </div>
          <button
            onClick={handleDelete}
            disabled={deleting}
            className="text-sm font-medium text-red-500 hover:text-red-700 disabled:opacity-50 dark:text-red-300 dark:hover:text-red-300"
          >
            {deleting ? "Deleting…" : "Delete"}
          </button>
        </div>
      </div>

      {/* Product form */}
      <form onSubmit={handleSave} className="space-y-5 rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-700 dark:bg-slate-800">
        {saveError && (
          <div className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">{saveError}</div>
        )}
        {saved && (
          <div className="rounded-lg bg-green-50 px-4 py-3 text-sm text-green-700 dark:bg-green-950 dark:text-green-400">Saved.</div>
        )}

        <div>
          <label className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-200">Name</label>
          <input
            type="text"
            value={form.name}
            onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
            required
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy dark:border-slate-600 dark:text-slate-100 dark:focus:border-sky-400 dark:focus:ring-sky-400"
          />
        </div>

        <div>
          <label className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-200">Slug</label>
          <input
            type="text"
            value={form.slug}
            onChange={(e) => setForm((f) => ({ ...f, slug: e.target.value }))}
            required
            pattern="[a-z0-9-]+"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono text-slate-900 focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy dark:border-slate-600 dark:text-slate-100 dark:focus:border-sky-400 dark:focus:ring-sky-400"
          />
        </div>

        <div>
          <label className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-200">
            Description <span className="font-normal text-slate-500 dark:text-slate-400">(optional)</span>
          </label>
          <textarea
            value={form.description}
            onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
            rows={3}
            className="w-full resize-none rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy dark:border-slate-600 dark:text-slate-100 dark:focus:border-sky-400 dark:focus:ring-sky-400"
          />
        </div>

        {product.type === "MEMBERSHIP" && (
          <div>
            <label className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-200">
              Features <span className="font-normal text-slate-500 dark:text-slate-400">(one per line)</span>
            </label>
            <textarea
              value={form.features}
              onChange={(e) => setForm((f) => ({ ...f, features: e.target.value }))}
              rows={5}
              className="w-full resize-none rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy dark:border-slate-600 dark:text-slate-100 dark:focus:border-sky-400 dark:focus:ring-sky-400"
            />
          </div>
        )}

        <ImageField
          label="Product image"
          uploadEndpoint="/api/admin/media/upload"
          value={form.imageUrl}
          onChange={(url) => setForm((f) => ({ ...f, imageUrl: url }))}
        />

        <div className="flex items-center gap-8">
          <div className="flex items-center gap-2">
            <input
              id="active"
              type="checkbox"
              checked={form.active}
              onChange={(e) => setForm((f) => ({ ...f, active: e.target.checked }))}
              className="h-4 w-4 rounded border-slate-300 text-navy focus:ring-navy dark:border-slate-600 dark:text-sky-300 dark:focus:ring-sky-400"
            />
            <label htmlFor="active" className="text-sm font-medium text-slate-700 dark:text-slate-200">Active</label>
          </div>

          <div>
            <label className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-200">Sort Order</label>
            <input
              type="number"
              value={form.sortOrder}
              onChange={(e) => setForm((f) => ({ ...f, sortOrder: e.target.value }))}
              min="0"
              className="w-24 rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy dark:border-slate-600 dark:text-slate-100 dark:focus:border-sky-400 dark:focus:ring-sky-400"
            />
          </div>
        </div>

        <div className="flex justify-end border-t border-slate-100 pt-4 dark:border-slate-700">
          <button
            type="submit"
            disabled={saving}
            className="rounded-lg bg-navy px-4 py-2 text-sm font-semibold text-white hover:bg-navy-dark disabled:opacity-50 transition-colors dark:bg-sky-700 dark:hover:bg-sky-800"
          >
            {saving ? "Saving…" : "Save Changes"}
          </button>
        </div>
      </form>

      <ProductMediaSection productId={product.id} initial={media} />

      {/* Prices section */}
      <div className="mt-8">
        <h2 className="mb-1 text-lg font-semibold text-slate-900 dark:text-slate-100">
          {product.type === "BOOK" ? "Prices on file" : "Prices"}
        </h2>
        <p className="mb-4 text-xs text-slate-500 dark:text-slate-400">
          {product.type === "BOOK"
            ? "Every price saved for this book. Add or change book prices in Formats below, one per paperback or hardcover; the manual form here is only for special cases."
            : product.type === "MEMBERSHIP"
              ? "The plans shown on the join page and at checkout: monthly, annual and free. Add each plan's price here."
              : "The prices customers can pay for this product."}
        </p>

        {product.prices.length > 0 ? (
          <div className="mb-4 overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800">
            <table className="min-w-full divide-y divide-slate-100 dark:divide-slate-700">
              <thead className="bg-slate-50 dark:bg-slate-900">
                <tr>
                  <th className="px-4 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Interval</th>
                  <th className="px-4 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Amount</th>
                  <th className="px-4 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Role</th>
                  <th className="px-4 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Active</th>
                  <th className="px-4 py-2.5 text-right text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
                {product.prices.map((price) => (
                  <tr key={price.id} className="hover:bg-slate-50 dark:hover:bg-slate-700">
                    <td className="px-4 py-2.5 text-sm text-slate-700 dark:text-slate-200">
                      {INTERVAL_LABEL[price.interval] ?? price.interval}
                      {price.trialDays ? ` (${price.trialDays}d)` : ""}
                    </td>
                    <td className="px-4 py-2.5 text-sm text-slate-700 dark:text-slate-200">
                      {price.amount === 0 ? "Free" : `$${(price.amount / 100).toFixed(2)}`}
                      {product.type === "BOOK" && price.active && !bookFormats.some((f) => f.priceId === price.id) && (
                        <span className="ml-2 rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800 dark:text-amber-300">Not used by a format</span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-sm text-slate-700 dark:text-slate-200">{price.membershipRole ?? "—"}</td>
                    <td className="px-4 py-2.5">
                      <span className={`inline-flex h-5 w-5 items-center justify-center rounded-full text-xs ${price.active ? "bg-green-100 text-green-700 dark:bg-green-900 dark:text-green-400" : "bg-slate-100 text-slate-500 dark:text-slate-300 dark:bg-slate-700"}`}>
                        {price.active ? "✓" : "—"}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <button
                        onClick={() => handleTogglePrice(price.id, !price.active)}
                        className="mr-4 text-sm font-medium text-slate-500 hover:text-navy dark:text-slate-400 dark:hover:text-sky-300"
                      >
                        {price.active ? "Turn off" : "Turn on"}
                      </button>
                      <button
                        onClick={() => handleRemovePrice(price.id)}
                        className="text-sm font-medium text-red-500 hover:text-red-700 dark:text-red-300 dark:hover:text-red-300"
                      >
                        Remove
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="mb-4 text-sm text-slate-500 dark:text-slate-400">No prices configured yet.</p>
        )}

        {/* Add price form. Books add prices through Formats below, so it starts collapsed there. */}
        <details open={product.type !== "BOOK"} className="group">
          <summary
            className={
              product.type === "BOOK"
                ? "mb-3 cursor-pointer text-sm font-medium text-slate-500 hover:text-navy dark:text-slate-400 dark:hover:text-sky-300"
                : "sr-only"
            }
          >
            {product.type === "BOOK" ? "Add a price manually (special cases only)" : "Add price"}
          </summary>
        <form onSubmit={handleAddPrice} className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-700 dark:bg-slate-800">
          <h3 className="mb-4 text-sm font-semibold text-slate-700 dark:text-slate-200">
            {product.type === "MEMBERSHIP" ? "Add membership price" : "Add Price"}
          </h3>

          {priceError && (
            <div className="mb-3 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">{priceError}</div>
          )}

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-300">Interval</label>
              <select
                value={priceForm.interval}
                onChange={(e) => setPriceForm((f) => ({ ...f, interval: e.target.value }))}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy dark:border-slate-600 dark:text-slate-100 dark:focus:border-sky-400 dark:focus:ring-sky-400"
              >
                <option value="MONTHLY">Monthly</option>
                <option value="ANNUAL">Annual</option>
                <option value="ONE_TIME">One-Time</option>
              </select>
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-300">
                Amount (USD)
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={priceForm.amountDollars}
                onChange={(e) => setPriceForm((f) => ({ ...f, amountDollars: e.target.value }))}
                placeholder="0.00"
                required
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 placeholder-slate-400 focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy dark:border-slate-600 dark:text-slate-100 dark:focus:border-sky-400 dark:focus:ring-sky-400"
              />
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-300">Membership Role</label>
              <select
                value={priceForm.membershipRole}
                onChange={(e) => setPriceForm((f) => ({ ...f, membershipRole: e.target.value }))}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy dark:border-slate-600 dark:text-slate-100 dark:focus:border-sky-400 dark:focus:ring-sky-400"
              >
                {ROLE_OPTIONS.map((r) => (
                  <option key={r.value} value={r.value}>{r.label}</option>
                ))}
              </select>
            </div>

            {(priceForm.interval === "MONTHLY" || priceForm.interval === "ANNUAL") && (
              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-300">Trial Days (optional)</label>
                <input
                  type="number"
                  min="1"
                  value={priceForm.trialDays}
                  onChange={(e) => setPriceForm((f) => ({ ...f, trialDays: e.target.value }))}
                  placeholder="30"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 placeholder-slate-400 focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy dark:border-slate-600 dark:text-slate-100 dark:focus:border-sky-400 dark:focus:ring-sky-400"
                />
              </div>
            )}
          </div>

          <div className="mt-4 flex items-center justify-between">
            <label className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
              <input
                type="checkbox"
                checked={priceForm.active}
                onChange={(e) => setPriceForm((f) => ({ ...f, active: e.target.checked }))}
                className="h-4 w-4 rounded border-slate-300 text-navy focus:ring-navy dark:border-slate-600 dark:text-sky-300 dark:focus:ring-sky-400"
              />
              Active
            </label>
            <button
              type="submit"
              disabled={addingPrice}
              className="rounded-lg bg-navy px-4 py-2 text-sm font-semibold text-white hover:bg-navy-dark disabled:opacity-50 transition-colors dark:bg-sky-700 dark:hover:bg-sky-800"
            >
              {addingPrice ? "Adding…" : "+ Add Price"}
            </button>
          </div>
        </form>
        </details>
      </div>

      {product.type === "BOOK" && (
        <BookFormatsSection
          productId={product.id}
          prices={product.prices}
          formats={bookFormats}
        />
      )}

      {/* Stripe sync: last, because it pushes the prices and formats above */}
      <div className="mt-8 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-700 dark:bg-slate-800">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Stripe</h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Creates or updates the Stripe product and syncs any prices that haven't been pushed yet.
            </p>
          </div>
          <button
            type="button"
            onClick={handleStripeSync}
            disabled={syncLoading}
            className="shrink-0 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:border-navy hover:text-navy disabled:opacity-50 transition-colors dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:text-sky-300"
          >
            {syncLoading ? "Syncing…" : "Sync to Stripe"}
          </button>
        </div>
        {syncResult && (
          <p className={`mt-3 text-xs font-medium ${syncResult.ok ? "text-green-700 dark:text-green-400" : "text-red-600 dark:text-red-400"}`}>
            {syncResult.text}
          </p>
        )}
      </div>
    </div>
  );
};

AdminProductEdit.getLayout = (page) => <AdminLayout>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps = async (context) => {
  const session = await getServerSession(context.req, context.res, authOptions);
  if (!session || !["ADMIN", "SUPER_ADMIN"].includes(session.user.adminRole)) {
    return { redirect: { destination: `/signin?callbackUrl=${encodeURIComponent(context.resolvedUrl)}`, permanent: false } };
  }

  const { id } = context.params as { id: string };
  const product = await db.product.findUnique({
    where: { id },
    include: { prices: { orderBy: { createdAt: "asc" } } },
  });

  if (!product) return { notFound: true };

  const media = await db.productMedia.findMany({
    where: { productId: id },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    select: { id: true, kind: true, url: true },
  });

  const rows = product.type === "BOOK" ? await fetchBookFormats([product.id]) : [];
  const bookFormats: BookFormatRow[] = rows.map((r) => ({
    format: r.format,
    amazonUrl: r.amazonUrl,
    priceId: r.priceId,
    exists: true,
  }));

  return {
    props: {
      product: JSON.parse(JSON.stringify(product)),
      media: JSON.parse(JSON.stringify(media)),
      bookFormats: JSON.parse(JSON.stringify(bookFormats)),
    },
  };
};

export default AdminProductEdit;
