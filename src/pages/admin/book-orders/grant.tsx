import { useState } from "react";
import Link from "next/link";
import { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { fetchBookFormats } from "@/lib/book-formats";
import { AdminLayout } from "@/components/layout/AdminLayout";
import type { NextPageWithLayout } from "@/types/next";

interface BookOption {
  id: string;
  label: string;
}

interface Props {
  books: BookOption[];
}

interface GrantResult {
  bookOrderId: string;
  productName: string;
  email: string;
}

const inputClass =
  "w-full rounded-xl border border-navy/15 bg-cream px-3 py-2 text-sm text-navy focus:border-amber focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-sky-300";
const labelClass = "block text-xs font-bold uppercase tracking-wide text-ink-soft mb-1 dark:text-slate-300";

const EMPTY_FORM = { email: "" };

const GrantBookOrderPage: NextPageWithLayout<Props> = ({ books }) => {
  const [form, setForm] = useState({ ...EMPTY_FORM, priceId: books[0]?.id ?? "" });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<GrantResult | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setResult(null);
    setSubmitting(true);
    try {
      const res = await fetch("/api/admin/book-orders/grant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: form.email.trim(), priceId: form.priceId }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Couldn't create the test order.");
        return;
      }
      setResult(data as GrantResult);
      setForm({ email: form.email, priceId: form.priceId });
    } catch {
      setError("Something went wrong. Nothing was saved.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto max-w-3xl">
      <div className="mb-6">
        <Link href="/admin/book-orders" className="text-sm font-semibold text-ink-soft hover:text-navy dark:text-slate-300 dark:hover:text-sky-300">
          ← Back to book orders
        </Link>
        <h1 className="mt-2 text-2xl font-display font-normal text-navy dark:text-sky-300">Grant a test book order</h1>
        <p className="mt-1 text-sm text-ink-soft dark:text-slate-300">
          Marks a book as purchased for an existing account — no Stripe, no charge — so you can test
          fulfillment, the free 90-day gift membership, and the purchase-receipt email without really
          buying anything. Requires an account that already exists; use your own or a dedicated QA account.
        </p>
      </div>

      {books.length === 0 ? (
        <div className="rounded-2xl border border-amber/40 bg-amber/10 p-6">
          <p className="text-sm font-semibold text-navy dark:text-sky-300">No eligible book prices to grant.</p>
          <p className="mt-1 text-sm text-ink-soft dark:text-slate-300">
            Add an active, one-time, non-Kindle price under{" "}
            <Link href="/admin/products" className="font-semibold text-navy hover:underline dark:text-sky-300">
              Products
            </Link>{" "}
            first.
          </p>
        </div>
      ) : (
        <>
          {result && (
            <div className="mb-6 rounded-2xl border border-green-300 bg-green-50 p-6 dark:bg-green-950">
              <p className="font-bold text-green-800 dark:text-green-200">
                {result.email} now has a PAID order for {result.productName} — no charge.
              </p>
              <p className="mt-1 text-sm text-green-900">
                The free 90-day gift membership and purchase-receipt email fired the same as a real
                purchase.
              </p>
              <Link
                href={`/admin/book-orders`}
                className="mt-3 inline-block text-sm font-semibold text-navy hover:underline dark:text-sky-300"
              >
                View in book orders list →
              </Link>
            </div>
          )}

          <form onSubmit={handleSubmit} className="rounded-2xl border border-navy/8 bg-white p-6 dark:border-slate-700 dark:bg-slate-800">
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className={labelClass} htmlFor="grant-book-email">
                  Account email
                </label>
                <input
                  id="grant-book-email"
                  type="email"
                  required
                  value={form.email}
                  onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
                  className={inputClass}
                />
                <p className="mt-1 text-xs text-ink-soft dark:text-slate-300">Has to be an existing account.</p>
              </div>
              <div>
                <label className={labelClass} htmlFor="grant-book-price">
                  Book
                </label>
                <select
                  id="grant-book-price"
                  required
                  value={form.priceId}
                  onChange={(e) => setForm((f) => ({ ...f, priceId: e.target.value }))}
                  className={inputClass}
                >
                  {books.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="mt-6 flex items-center gap-3">
              <button
                type="submit"
                disabled={submitting}
                className="rounded-xl bg-amber px-5 py-2 text-sm font-bold text-navy-dark hover:bg-amber-dark disabled:opacity-50"
              >
                {submitting ? "Creating..." : "Grant test order"}
              </button>
              {error && <p className="text-sm font-semibold text-red-600 dark:text-red-300">{error}</p>}
            </div>
          </form>
        </>
      )}
    </div>
  );
};

GrantBookOrderPage.getLayout = (page) => <AdminLayout>{page}</AdminLayout>;
export default GrantBookOrderPage;

export const getServerSideProps: GetServerSideProps<Props> = async (context) => {
  const session = await getServerSession(context.req, context.res, authOptions);
  if (!session || !["ADMIN", "SUPER_ADMIN"].includes(session.user.adminRole)) {
    return {
      redirect: {
        destination: `/signin?callbackUrl=${encodeURIComponent(context.resolvedUrl)}`,
        permanent: false,
      },
    };
  }

  // Same filters the grant endpoint validates against (BOOK, active,
  // one-time, not Kindle), so the dropdown can never offer something the
  // server will reject.
  const products = await db.product.findMany({
    where: { type: "BOOK", active: true },
    select: {
      id: true,
      name: true,
      prices: { where: { active: true, interval: "ONE_TIME" }, select: { id: true, amount: true } },
    },
  });

  const formats = await fetchBookFormats(products.map((p) => p.id));
  const digitalPriceIds = new Set(
    formats.filter((f) => f.format === "DIGITAL" && f.priceId).map((f) => f.priceId)
  );

  const books: BookOption[] = products.flatMap((p) =>
    p.prices
      .filter((price) => !digitalPriceIds.has(price.id))
      .map((price) => ({
        id: price.id,
        label: `${p.name} — $${(price.amount / 100).toFixed(2)}`,
      }))
  );

  return { props: { books } };
};
