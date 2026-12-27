import Link from "next/link";
import { useRouter } from "next/router";
import { useEffect, useState } from "react";
import type { GetServerSideProps } from "next";
import { apiRequest } from "@/components/admin/market/ui";
import { FormMessage, RingHeroCard, StatusChip, type Tone } from "@/components/dashboard/parts";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { ListingForm, type Option } from "@/components/market/ListingForm";
import { ServiceAreaPicker } from "@/components/market/ServiceAreaPicker";
import { SellerShell, sellerCard, sellerPrimaryBtn, sellerQuietBtn, sellerUrl } from "@/components/market/seller-ui";
import { draftFromListing } from "@/lib/market/listing-form";
import type { ListingStatusName } from "@/lib/market/listing-rules";
import { onPreviewSite } from "@/lib/market/preview-env";
import { activeCategories, defaultCancelHours, loadListingsPage, shippingOptions } from "@/lib/market/seller-listing-page";
import { getListing, listingProblems, listingView } from "@/lib/market/seller-listings";
import type { NextPageWithLayout } from "@/types/next";

type Listing = Parameters<typeof draftFromListing>[0] & {
  id: string;
  status: ListingStatusName;
  rejectionReason: string | null;
  unpublishedBy: "SELLER" | "ADMIN" | null;
  unpublishReason: string | null;
  publishedAt: string | null;
  updatedAt: string;
  territories: { territory: { id: string; name: string; scope: string } }[];
};

interface Props {
  sellerId: string;
  isTest: boolean;
  canEdit: boolean;
  listing: Listing;
  problems: string[];
  categories: Option[];
  shipping: Option[];
  cancelDefault: number | null;
  preview: boolean;
  justCreated: boolean;
}

const STATUS: Record<ListingStatusName, { tone: Tone; text: string; line: string }> = {
  DRAFT: { tone: "neutral", text: "Draft", line: "Only you can see this. Finish it, then send it for review." },
  PENDING_REVIEW: { tone: "watch", text: "In review", line: "We're looking at it. You can change it once we've decided." },
  APPROVED: { tone: "ok", text: "Live", line: "This listing is on the shop. Big changes to it need a new review." },
  REJECTED: { tone: "action", text: "Needs changes", line: "We sent this back. Fix what's below, save, then send it again." },
  UNPUBLISHED: { tone: "neutral", text: "Unpublished", line: "This listing is off the shop. Changing the title, price, description, pictures, type or category makes it a draft again." },
};

const ListingPage: NextPageWithLayout<Props> = ({ isTest, sellerId, canEdit, listing, problems: initialProblems, categories, shipping, cancelDefault, preview, justCreated }) => {
  const router = useRouter();
  // After a failed submit the API's own list wins until the page loads fresh data.
  const [latest, setLatest] = useState<string[] | null>(null);
  useEffect(() => setLatest(null), [initialProblems]);
  const problems = latest ?? initialProblems;
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(justCreated ? { ok: true, text: "Draft saved." } : null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<"unpublish" | "delete" | null>(null);
  // A listing we took down stays as it is until we put it back.
  const takenDown = listing.status === "UNPUBLISHED" && listing.unpublishedBy === "ADMIN";
  const editable = canEdit && !takenDown;
  const s = takenDown ? { tone: "action" as Tone, text: "Taken down", line: "We took this listing off the shop. It can't be edited or put back from your side." } : STATUS[listing.status];
  const base = "/api/market/seller/listings/" + encodeURIComponent(listing.id);
  const refresh = () => router.replace(router.asPath, undefined, { scroll: false });

  async function act(kind: "submit" | "unpublish" | "delete") {
    setBusy(kind);
    setNotice(null);
    const res = await apiRequest<unknown>(sellerUrl(kind === "delete" ? base : base + "/" + kind, sellerId), { method: kind === "delete" ? "DELETE" : "POST", body: kind === "delete" ? undefined : {} });
    setBusy(null);
    setConfirm(null);
    if (res.ok) {
      if (kind === "delete") return void router.push(sellerUrl("/account/seller/listings", sellerId));
      setNotice({ ok: true, text: kind === "submit" ? "Sent for review. We'll look at it soon." : "Unpublished. It's off the shop now." });
      return void refresh();
    }
    setNotice({ ok: false, text: res.error });
    if (res.code === "not_ready") {
      // The API lists what's missing.
      const again = await apiRequest<{ problems: string[] }>(sellerUrl(base, sellerId));
      if (again.ok) setLatest(again.data.problems);
    }
  }

  const canSubmit = editable && listing.status === "DRAFT";
  const canDelete = editable && (listing.status === "DRAFT" || listing.status === "REJECTED") && listing.publishedAt === null;
  const isService = listing.type === "SERVICE";

  return (
    <SellerShell title={listing.title} tab={listing.title} isTest={isTest}>
      <div className="mx-auto mt-6 max-w-3xl space-y-6">
        <Link href={sellerUrl("/account/seller/listings", sellerId)} className="text-sm font-semibold text-navy underline">Back to your listings</Link>
        <RingHeroCard eyebrow="Listing" title={listing.title} line={s.line} ring={null}>
          <span data-testid="listing-status"><StatusChip tone={s.tone}>{s.text}</StatusChip></span>
        </RingHeroCard>
        {notice && <FormMessage ok={notice.ok}>{notice.text}</FormMessage>}

        {listing.rejectionReason && (listing.status === "REJECTED" || listing.status === "DRAFT") && (
          <section className="rounded-2xl border border-red-200 bg-red-50 p-5 text-sm text-red-900" aria-labelledby="why-title">
            <h2 id="why-title" className="font-bold">Why we sent it back</h2>
            <p className="mt-1 whitespace-pre-wrap break-words">{listing.rejectionReason}</p>
          </section>
        )}

        {takenDown && (
          <section className="rounded-2xl border border-red-200 bg-red-50 p-5 text-sm text-red-900" aria-labelledby="down-title" data-testid="listing-taken-down">
            <h2 id="down-title" className="font-bold">Why we took it down</h2>
            <p className="mt-1 whitespace-pre-wrap break-words">{listing.unpublishReason ?? "We didn't leave a reason. Contact us and we'll explain."}</p>
            <p className="mt-2">If you think we got it wrong, contact us through the website and we'll look again.</p>
          </section>
        )}

        {listing.status === "DRAFT" && (
          <section className={sellerCard} aria-labelledby="ready-title">
            <h2 id="ready-title" className="font-display text-xl font-normal text-navy">{problems.length === 0 ? "Ready to send" : "Before you can send it"}</h2>
            {problems.length === 0 ? (
              <p className="mt-2 text-sm text-ink">Everything we need is in place. Save any changes below first, then send it.</p>
            ) : (
              <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-ink" data-testid="listing-problems">
                {problems.map((p) => <li key={p}>{p}</li>)}
              </ul>
            )}
            {canSubmit && (
              <button type="button" onClick={() => act("submit")} disabled={busy !== null} className={`mt-4 ${sellerPrimaryBtn}`}>
                {busy === "submit" ? "Sending..." : "Send for review"}
              </button>
            )}
          </section>
        )}

        {isService && (
          <ServiceAreaPicker
            sellerId={sellerId}
            listingId={listing.id}
            places={listing.territories.map((t) => t.territory)}
            canEdit={editable && listing.status !== "PENDING_REVIEW"}
            onChanged={() => void refresh()}
          />
        )}

        <ListingForm
          key={listing.updatedAt + listing.territories.length}
          sellerId={sellerId}
          listingId={listing.id}
          status={listing.status}
          initial={draftFromListing(listing)}
          categories={categories}
          shipping={shipping}
          cancelDefault={cancelDefault}
          canEdit={editable}
          onPreviewSite={preview}
          onSaved={() => void refresh()}
        />

        {editable && (listing.status === "APPROVED" || canDelete) && (
          <section className={sellerCard} aria-labelledby="more-title">
            <h2 id="more-title" className="font-display text-xl font-normal text-navy">More</h2>
            {listing.status === "APPROVED" && (
              <div className="mt-3">
                <p className="text-sm text-ink">Take this listing off the shop. You can&apos;t put it back yourself, so ask us if you need that.</p>
                {confirm === "unpublish" ? (
                  <div className="mt-3 flex flex-wrap items-center gap-3" role="group" aria-label="Confirm unpublish">
                    <span className="text-sm font-semibold text-ink">Unpublish &quot;{listing.title}&quot;?</span>
                    <button type="button" onClick={() => act("unpublish")} disabled={busy !== null} className={sellerPrimaryBtn}>{busy === "unpublish" ? "Working..." : "Yes, unpublish it"}</button>
                    <button type="button" onClick={() => setConfirm(null)} className={sellerQuietBtn}>Keep it live</button>
                  </div>
                ) : (
                  <button type="button" onClick={() => setConfirm("unpublish")} className={`mt-3 ${sellerQuietBtn}`}>Unpublish</button>
                )}
              </div>
            )}
            {canDelete && (
              <div className="mt-4">
                <p className="text-sm text-ink">Delete this draft for good. It was never published.</p>
                {confirm === "delete" ? (
                  <div className="mt-3 flex flex-wrap items-center gap-3" role="group" aria-label="Confirm delete">
                    <span className="text-sm font-semibold text-ink">Delete &quot;{listing.title}&quot;?</span>
                    <button type="button" onClick={() => act("delete")} disabled={busy !== null} className="rounded-lg bg-red-700 px-4 py-2.5 text-sm font-bold text-white hover:bg-red-800 disabled:opacity-60">{busy === "delete" ? "Deleting..." : "Yes, delete it"}</button>
                    <button type="button" onClick={() => setConfirm(null)} className={sellerQuietBtn}>Keep it</button>
                  </div>
                ) : (
                  <button type="button" onClick={() => setConfirm("delete")} className={`mt-3 ${sellerQuietBtn}`}>Delete draft</button>
                )}
              </div>
            )}
          </section>
        )}
      </div>
    </SellerShell>
  );
};

ListingPage.getLayout = (page) => <SiteLayout>{page}</SiteLayout>;

export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  const r = await loadListingsPage(ctx);
  if ("stop" in r) return r.stop;
  const id = ctx.params?.id;
  if (typeof id !== "string") return { notFound: true };
  // Scoped by the seller: someone else's listing is a 404, the same as one that doesn't exist.
  const row = await getListing(r.seller.id, id);
  if (!row) return { notFound: true };
  const [categories, shipping, problems, cancelDefault] = await Promise.all([activeCategories(), shippingOptions(r.seller.id), listingProblems(r.seller.id, row), defaultCancelHours()]);
  // A listing's current category may have been closed since; keep it in the list so the form still shows it.
  const current = categories.some((c) => c.id === row.categoryId) ? categories : [...categories, { id: row.categoryId, name: row.category.name + " (closed)" }];
  return {
    props: {
      isTest: r.seller.isTest, sellerId: r.seller.id,
      canEdit: r.canEdit,
      listing: JSON.parse(JSON.stringify(listingView(row))),
      problems,
      categories: current,
      shipping,
      cancelDefault,
      preview: onPreviewSite(),
      justCreated: ctx.query.created === "1",
    },
  };
};

export default ListingPage;
