import Link from "next/link";
import { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import type { Product } from "@prisma/client";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { StatStrip, InsightPanel } from "@/components/dashboard/parts";
import { productInsights } from "@/lib/insights/products";
import { daysAgoDate, plural } from "@/lib/admin-stats";
import type { NextPageWithLayout } from "@/types/next";

const TYPE_LABEL: Record<string, string> = {
  MEMBERSHIP: "Membership",
  BOOK: "Book",
  DIGITAL: "Digital",
  PHYSICAL: "Physical",
};

type ProductWithCount = Product & { _count: { prices: number } };

interface Summary {
  active: number;
  inactive: number;
  // Paid sales in the last 30 days, per product id.
  salesByProduct: Record<string, number>;
  sales30: number;
  topSeller: { name: string; sales: number } | null;
  incomplete: number;
}

interface Props {
  products: ProductWithCount[];
  summary: Summary | null;
}

const AdminProductsPage: NextPageWithLayout<Props> = ({ products, summary }) => {
  return (
    <div>
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-display font-normal text-slate-900 dark:text-slate-100">Products</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Manage membership plans, books, and other products.
          </p>
        </div>
        <Link
          href="/admin/products/new"
          className="inline-flex items-center gap-2 rounded-lg bg-navy px-4 py-2 text-sm font-semibold text-white no-underline hover:bg-navy-dark transition-colors dark:bg-sky-700 dark:hover:bg-sky-800"
        >
          + New Product
        </Link>
      </div>

      {summary && products.length > 0 && (
        <>
          <InsightPanel insights={productInsights({ incomplete: summary.incomplete })} />
          <StatStrip
            tiles={[
              { label: "Active", value: summary.active, hint: "On sale or shown on the site" },
              { label: "Inactive", value: summary.inactive, hint: "Switched off" },
              {
                label: "Sales, last 30 days",
                value: summary.sales30,
                hint: summary.topSeller
                  ? `Top: ${summary.topSeller.name} (${summary.topSeller.sales})`
                  : "Paid book orders and new memberships",
              },
              {
                label: "Missing setup",
                value: summary.incomplete,
                hint: "Active, no price or no image",
                tone: summary.incomplete > 0 ? "watch" : undefined,
              },
            ]}
          />
        </>
      )}

      {products.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-12 text-center dark:border-slate-700 dark:bg-slate-800">
          <p className="text-sm font-medium text-slate-500 dark:text-slate-400">No products yet.</p>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">Create your first product to get started.</p>
          <Link
            href="/admin/products/new"
            className="mt-4 inline-flex items-center gap-1 rounded-lg bg-navy px-4 py-2 text-sm font-semibold text-white no-underline hover:bg-navy-dark dark:bg-sky-700 dark:hover:bg-sky-800"
          >
            + New Product
          </Link>
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800">
          <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 dark:divide-slate-700">
            <thead className="bg-slate-50 dark:bg-slate-900">
              <tr>
                <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Name</th>
                <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Type</th>
                <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Active</th>
                <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Prices</th>
                {summary && (
                  <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Sales (30 days)</th>
                )}
                <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Sort</th>
                <th className="px-4 py-3 text-right text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
              {products.map((product) => (
                <tr key={product.id} className="hover:bg-slate-50 dark:hover:bg-slate-700">
                  <td className="px-4 py-3">
                    <div>
                      <p className="text-sm font-medium text-slate-900 dark:text-slate-100">{product.name}</p>
                      <p className="text-xs text-slate-500 dark:text-slate-400">{product.slug}</p>
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <span className="inline-flex rounded-full bg-navy/10 px-2.5 py-0.5 text-xs font-medium text-navy dark:text-sky-300">
                      {TYPE_LABEL[product.type] ?? product.type}
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    <span className={`inline-flex h-5 w-5 items-center justify-center rounded-full text-xs ${product.active ? "bg-green-100 text-green-700 dark:bg-green-900 dark:text-green-400" : "bg-slate-100 text-slate-500 dark:text-slate-300 dark:bg-slate-700"}`}>
                      {product.active ? "✓" : "—"}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-sm text-slate-700 dark:text-slate-200">{product._count.prices}</td>
                  {summary && (
                    <td className="px-4 py-3 text-sm text-slate-700 dark:text-slate-200">
                      {plural(summary.salesByProduct[product.id] ?? 0, "sale")}
                    </td>
                  )}
                  <td className="px-4 py-3 text-sm text-slate-500 dark:text-slate-400">{product.sortOrder}</td>
                  <td className="px-4 py-3 text-right">
                    <Link
                      href={`/admin/products/${product.id}`}
                      className="text-sm font-medium text-navy no-underline hover:text-navy-dark dark:text-sky-300 dark:hover:text-sky-200"
                    >
                      Edit
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </div>
      )}
    </div>
  );
};

AdminProductsPage.getLayout = (page) => <AdminLayout>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps = async (context) => {
  const session = await getServerSession(context.req, context.res, authOptions);
  if (!session || !["ADMIN", "SUPER_ADMIN"].includes(session.user.adminRole)) {
    return { redirect: { destination: `/signin?callbackUrl=${encodeURIComponent(context.resolvedUrl)}`, permanent: false } };
  }

  const products = await db.product.findMany({
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    include: { _count: { select: { prices: true } } },
  });

  // Summary cards: a failure here shows no cards rather than breaking the page.
  let summary: Summary | null = null;
  try {
    const since = daysAgoDate(30);
    const [bookSales, membershipSales, setupRows] = await Promise.all([
      // `source` was added to BookOrder by a recent migration; the generated client
      // types may lag, so the filter is passed through untyped.
      db.bookOrder.findMany({
        where: {
          createdAt: { gte: since },
          source: "STRIPE",
          status: { in: ["PAID", "SHIPPED", "DELIVERED"] },
        } as never,
        select: { productId: true },
      }),
      db.userMembership.findMany({
        where: { createdAt: { gte: since }, source: "STRIPE" },
        select: { price: { select: { productId: true } } },
      }),
      db.product.findMany({
        where: { active: true },
        select: { id: true, type: true, imageUrl: true, _count: { select: { prices: true, bookFormats: true } } },
      }),
    ]);
    const salesByProduct: Record<string, number> = {};
    for (const b of bookSales) salesByProduct[b.productId] = (salesByProduct[b.productId] ?? 0) + 1;
    for (const m of membershipSales) {
      const pid = m.price.productId;
      salesByProduct[pid] = (salesByProduct[pid] ?? 0) + 1;
    }
    const sales30 = Object.values(salesByProduct).reduce((a, b) => a + b, 0);
    let top: { name: string; sales: number } | null = null;
    for (const p of products) {
      const n = salesByProduct[p.id] ?? 0;
      if (n > 0 && (!top || n > top.sales)) top = { name: p.name, sales: n };
    }
    const incomplete = setupRows.filter(
      (p) =>
        (p._count.prices === 0 && p._count.bookFormats === 0) || (p.type === "BOOK" && !p.imageUrl),
    ).length;
    summary = {
      active: products.filter((p) => p.active).length,
      inactive: products.filter((p) => !p.active).length,
      salesByProduct,
      sales30,
      topSeller: top,
      incomplete,
    };
  } catch {
    summary = null;
  }

  return { props: { products: JSON.parse(JSON.stringify(products)), summary } };
};

export default AdminProductsPage;
