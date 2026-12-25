import Link from "next/link";
import { useState } from "react";
import type { GetServerSideProps } from "next";
import { fmtDate } from "@/components/admin/market/ui";
import { FilterStatCard, StatusChip, type Tone } from "@/components/dashboard/parts";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { SellerShell, sellerCard, sellerPrimaryBtn, sellerQuietBtn, sellerUrl } from "@/components/market/seller-ui";
import { formatDollars } from "@/lib/market/listing-form";
import type { ListingStatusName } from "@/lib/market/listing-rules";
import { loadListingsPage } from "@/lib/market/seller-listing-page";
import { listSellerListings } from "@/lib/market/seller-listings";
import type { NextPageWithLayout } from "@/types/next";

interface Row {
  id: string;
  title: string;
  type: "GOODS_PHYSICAL" | "GOODS_DIGITAL" | "SERVICE";
  status: ListingStatusName;
  priceCents: number;
  category: string;
  updatedAt: string;
  rejectionReason: string | null;
}
interface Props {
  sellerId: string;
  isTest: boolean;
  canEdit: boolean;
  rows: Row[];
}

const STATUS: Record<ListingStatusName, { tone: Tone; text: string }> = {
  DRAFT: { tone: "neutral", text: "Draft" },
  PENDING_REVIEW: { tone: "watch", text: "In review" },
  APPROVED: { tone: "ok", text: "Live" },
  REJECTED: { tone: "action", text: "Needs changes" },
  UNPUBLISHED: { tone: "neutral", text: "Unpublished" },
};
const TYPE: Record<Row["type"], string> = { GOODS_PHYSICAL: "Physical item", GOODS_DIGITAL: "Digital item", SERVICE: "Service" };
const FILTERS: { key: ListingStatusName; label: string }[] = [
  { key: "APPROVED", label: "Live" },
  { key: "PENDING_REVIEW", label: "In review" },
  { key: "DRAFT", label: "Drafts" },
  { key: "REJECTED", label: "Needs changes" },
  { key: "UNPUBLISHED", label: "Unpublished" },
];

const ListingsPage: NextPageWithLayout<Props> = ({ isTest, sellerId, canEdit, rows }) => {
  const [filter, setFilter] = useState<ListingStatusName | null>(null);
  const shown = filter ? rows.filter((r) => r.status === filter) : rows;
  const count = (s: ListingStatusName) => rows.filter((r) => r.status === s).length;
  const needs = count("REJECTED");

  return (
    <SellerShell title="Your listings" tab="Listings" isTest={isTest}>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-ink-soft">Everything you sell on Fixer Market starts here.</p>
        <span className="flex flex-wrap gap-2">
          <Link href={sellerUrl("/account/seller/shipping", sellerId)} className={sellerQuietBtn}>Shipping profiles</Link>
          <Link href={sellerUrl("/account/seller/availability", sellerId)} className={sellerQuietBtn}>Availability</Link>
          {canEdit && <Link href={sellerUrl("/account/seller/listings/new", sellerId)} className={sellerPrimaryBtn}>New listing</Link>}
        </span>
      </div>

      {needs > 0 && (
        <p role="status" className="mt-5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold text-red-900">
          {needs === 1 ? "1 listing was sent back to you." : needs + " listings were sent back to you."} Open {needs === 1 ? "it" : "them"} to see why.
        </p>
      )}

      {rows.length > 0 && (
        <div className="mt-6 grid grid-cols-2 gap-3 lg:grid-cols-5" role="group" aria-label="Filter by status">
          {FILTERS.map((f) => (
            <FilterStatCard key={f.key} label={f.label} value={count(f.key)} active={filter === f.key} onClick={() => setFilter(filter === f.key ? null : f.key)} />
          ))}
        </div>
      )}

      {rows.length === 0 ? (
        <div className={`${sellerCard} mt-6`} data-testid="listings-empty">
          <p className="font-bold text-navy">You haven&apos;t added a listing yet</p>
          <p className="mt-1 text-sm text-ink-soft">Add your first one. It saves as a draft, and you choose when to send it for review.</p>
          {canEdit && <Link href={sellerUrl("/account/seller/listings/new", sellerId)} className={`mt-4 ${sellerPrimaryBtn}`}>Add a listing</Link>}
        </div>
      ) : shown.length === 0 ? (
        <p className={`${sellerCard} mt-6 text-sm text-ink`}>Nothing here right now. <button type="button" onClick={() => setFilter(null)} className="font-semibold text-navy underline">Show all listings</button></p>
      ) : (
        <div className="mt-6 overflow-x-auto rounded-2xl border border-navy/10 bg-white">
          <table className="min-w-full text-sm">
            <caption className="sr-only">Your listings</caption>
            <thead>
              <tr className="border-b border-navy/10 text-left text-xs font-bold uppercase tracking-wide text-ink-soft">
                <th scope="col" className="px-4 py-3">Listing</th>
                <th scope="col" className="px-4 py-3">Type</th>
                <th scope="col" className="px-4 py-3">Status</th>
                <th scope="col" className="px-4 py-3 text-right">Price</th>
                <th scope="col" className="px-4 py-3">Changed</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-navy/10">
              {shown.map((r) => (
                <tr key={r.id}>
                  <td className="px-4 py-3 align-top">
                    <Link href={sellerUrl("/account/seller/listings/" + encodeURIComponent(r.id), sellerId)} className="font-semibold text-navy underline">{r.title}</Link>
                    <p className="text-xs text-ink-soft">{r.category}</p>
                  </td>
                  <td className="px-4 py-3 align-top text-ink">{TYPE[r.type]}</td>
                  <td className="px-4 py-3 align-top"><StatusChip tone={STATUS[r.status].tone}>{STATUS[r.status].text}</StatusChip></td>
                  <td className="px-4 py-3 text-right align-top tabular-nums text-ink">{formatDollars(r.priceCents)}</td>
                  <td className="px-4 py-3 align-top text-ink-soft" suppressHydrationWarning>{fmtDate(r.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!canEdit && <p className="mt-4 text-sm text-ink-soft">You can look at listings here. Only the owner or a manager can change them.</p>}
    </SellerShell>
  );
};

ListingsPage.getLayout = (page) => <SiteLayout>{page}</SiteLayout>;

export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  const r = await loadListingsPage(ctx);
  if ("stop" in r) return r.stop;
  const list = await listSellerListings(r.seller.id);
  const rows: Row[] = list.map((l) => ({
    id: l.id, title: l.title, type: l.type, status: l.status, priceCents: l.priceCents, category: l.category.name,
    updatedAt: l.updatedAt.toISOString(), rejectionReason: l.rejectionReason,
  }));
  return { props: { isTest: r.seller.isTest, sellerId: r.seller.id, canEdit: r.canEdit, rows } };
};

export default ListingsPage;
