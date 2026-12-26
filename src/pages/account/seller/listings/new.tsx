import Link from "next/link";
import type { GetServerSideProps } from "next";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { ListingForm, type Option } from "@/components/market/ListingForm";
import { SellerShell, sellerCard, sellerQuietBtn, sellerUrl } from "@/components/market/seller-ui";
import { onPreviewSite } from "@/lib/market/preview-env";
import { activeCategories, defaultCancelHours, loadListingsPage, shippingOptions } from "@/lib/market/seller-listing-page";
import type { NextPageWithLayout } from "@/types/next";

interface Props {
  sellerId: string;
  isTest: boolean;
  canEdit: boolean;
  categories: Option[];
  shipping: Option[];
  cancelDefault: number | null;
  preview: boolean;
}

const NewListingPage: NextPageWithLayout<Props> = ({ isTest, sellerId, canEdit, categories, shipping, cancelDefault, preview }) => (
  <SellerShell title="New listing" tab="New listing" isTest={isTest}>
    <div className="mx-auto mt-6 max-w-3xl space-y-6">
      <Link href={sellerUrl("/account/seller/listings", sellerId)} className="text-sm font-semibold text-navy underline">Back to your listings</Link>
      {!canEdit ? (
        <div className={sellerCard}>
          <p className="font-bold text-navy">Only the owner or a manager can add listings</p>
          <p className="mt-1 text-sm text-ink-soft">Ask them to add it, or to change your role.</p>
          <Link href={sellerUrl("/account/seller/listings", sellerId)} className={`mt-4 ${sellerQuietBtn}`}>Back to your listings</Link>
        </div>
      ) : categories.length === 0 ? (
        <div className={sellerCard}>
          <p className="font-bold text-navy">No categories are open yet</p>
          <p className="mt-1 text-sm text-ink-soft">Listings need a category, and we haven&apos;t set any up. Check back soon.</p>
        </div>
      ) : (
        <>
          <p className="text-sm text-ink-soft">Start with the basics. It saves as a draft, and nothing goes to review until you send it.</p>
          <ListingForm sellerId={sellerId} categories={categories} shipping={shipping} cancelDefault={cancelDefault} canEdit onPreviewSite={preview} />
        </>
      )}
    </div>
  </SellerShell>
);

NewListingPage.getLayout = (page) => <SiteLayout>{page}</SiteLayout>;

export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  const r = await loadListingsPage(ctx);
  if ("stop" in r) return r.stop;
  const [categories, shipping, cancelDefault] = await Promise.all([activeCategories(), shippingOptions(r.seller.id), defaultCancelHours()]);
  return { props: { isTest: r.seller.isTest, sellerId: r.seller.id, canEdit: r.canEdit, categories, shipping, cancelDefault, preview: onPreviewSite() } };
};

export default NewListingPage;
