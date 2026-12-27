import Image from "next/image";
import Link from "next/link";
import type { GetServerSideProps } from "next";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { AddToCart } from "@/components/market/AddToCart";
import { BookService } from "@/components/market/BookService";
import { CredentialBadges } from "@/components/market/CredentialBadges";
import { ReportListing } from "@/components/market/ReportListing";
import { ReturnTermsText } from "@/components/market/ReturnTerms";
import { ReviewsSection } from "@/components/market/Reviews";
import { Breadcrumbs, FOCUS, MarketHead, SECTION, type MetaProps } from "@/components/market/Storefront";
import type { BookingOffer } from "@/lib/market/booking-offer";
import type { Badge } from "@/lib/market/credential-rules";
import { marketGate } from "@/lib/market/gate";
import { withAggregateRating } from "@/lib/market/review-core";
import { loadListingReviews, type ReviewPage } from "@/lib/market/reviews";
import { SELLER_PROVIDED_LABEL, buyAction, listingJsonLd, priceText, stockLabel, type CartOption, type PublicListing } from "@/lib/market/storefront-core";
import { formatCents } from "@/lib/market/terms-form";
import { loadListing, pageMeta, showTestSellers } from "@/lib/market/storefront";
import type { NextPageWithLayout } from "@/types/next";

interface Props {
  meta: MetaProps;
  listing: PublicListing;
  checkoutOpen: boolean;
  bookingOpen: boolean;
  /** Empty unless this can go in the cart. */
  cartOptions: CartOption[];
  /** Null unless this is a service that can be booked right now. */
  booking: BookingOffer | null;
  /** Why it can't be, when booking is open. */
  bookingNote: string | null;
  jsonLd: Record<string, unknown>;
  /** Checked license or insurance for a service, current ones only. */
  badges: Badge[];
  /** Null while reviews are off. */
  reviews: ReviewPage | null;
}

const STOCK_STYLE = { in: "bg-forest text-white", low: "bg-amber text-navy-dark", out: "bg-ink text-white" } as const;

function Fact({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-1 border-t border-ink-soft/20 py-3 sm:grid-cols-[11rem_1fr]">
      <dt className="text-sm font-bold text-navy">{term}</dt>
      <dd className="text-ink">{children}</dd>
    </div>
  );
}

/** Seller-written text, always followed by the label that says it hasn't been checked. */
function SellerWritten({ text }: { text: string }) {
  return (
    <>
      <span className="block whitespace-pre-line">{text}</span>
      <span className="mt-1 block text-sm text-ink-soft">{SELLER_PROVIDED_LABEL}</span>
    </>
  );
}

const ListingPage: NextPageWithLayout<Props> = ({ meta, listing: l, checkoutOpen, bookingOpen, cartOptions, booking, bookingNote, jsonLd, badges, reviews }) => {
  const buy = buyAction(l.type, { checkoutOpen, bookingOpen });
  const [main, ...rest] = l.images;
  const s = l.service;
  return (
    <div className={SECTION + " py-10"}>
      <MarketHead
        title={l.title + " | Fixer Market"}
        description={l.description.replace(/\s+/g, " ").trim().slice(0, 155)}
        path={"/market/l/" + l.slug}
        meta={meta}
        jsonLd={jsonLd}
      />
      <Breadcrumbs
        items={[
          { label: "Fixer Market", href: "/market" },
          ...(l.category.parent ? [{ label: l.category.parent.name, href: "/market/c/" + l.category.parent.slug }] : []),
          { label: l.category.name, href: "/market/c/" + l.category.slug },
          { label: l.title },
        ]}
      />

      <div className="mt-6 grid gap-8 lg:grid-cols-2">
        <div>
          <div className="flex items-center justify-center overflow-hidden rounded-2xl bg-cream-panel" style={{ aspectRatio: "4/3" }}>
            {main ? (
              <Image src={main} alt={l.title} width={800} height={600} priority className="h-full w-full object-cover" />
            ) : (
              <span className="text-sm font-semibold text-ink-soft">No photo yet</span>
            )}
          </div>
          {rest.length > 0 && (
            <ul className="mt-3 grid grid-cols-4 gap-3">
              {rest.map((src, i) => (
                <li key={src + i} className="overflow-hidden rounded-lg bg-cream-panel" style={{ aspectRatio: "4/3" }}>
                  <Image src={src} alt={l.title + ", photo " + (i + 2) + " of " + l.images.length} width={200} height={150} loading="lazy" className="h-full w-full object-cover" />
                </li>
              ))}
            </ul>
          )}
        </div>

        <div>
          <p className="text-xs font-extrabold uppercase tracking-wider text-ink-soft">{l.typeLabel}</p>
          <h1 className="mt-1 font-display text-4xl leading-tight text-navy">{l.title}</h1>
          <p className="mt-2 text-ink-soft">
            from <Link href={"/market/s/" + l.seller.slug} className={"font-semibold text-navy underline underline-offset-2 " + FOCUS}>{l.seller.displayName}</Link>
          </p>

          <p className="mt-5 text-3xl font-bold tabular-nums text-ink">{priceText(l.minCents, l.maxCents)}</p>
          {l.shipping && (
            <p className="mt-1 text-ink-soft">
              {l.shipping.flat}
              {l.shipping.freeOver && <span className="block text-sm">{l.shipping.freeOver}</span>}
            </p>
          )}
          {l.type !== "SERVICE" && (
            <p className="mt-3">
              <span className={"inline-block rounded-full px-3 py-1 text-sm font-bold " + STOCK_STYLE[l.stock.state]}>{stockLabel(l.stock)}</span>
            </p>
          )}
          {s && <p className="mt-3 text-ink">{s.duration}. {s.deposit}.</p>}
          {s && badges.length > 0 && <div className="mt-4"><CredentialBadges badges={badges} /></div>}

          <div className="mt-6">
            {l.type === "SERVICE" && booking ? (
              <BookService key={l.slug} offer={booking} action={buy.label} />
            ) : buy.available && l.type !== "SERVICE" ? (
              <AddToCart key={l.slug} label={buy.label} options={cartOptions} />
            ) : (
              <>
                <button
                  type="button"
                  disabled
                  aria-disabled="true"
                  aria-describedby="buy-note"
                  className="w-full cursor-not-allowed rounded-lg bg-cream-panel px-5 py-3 text-base font-bold text-ink-soft sm:w-auto"
                >
                  {buy.label}
                </button>
                <p id="buy-note" className="mt-2 text-sm text-ink-soft">
                  {l.type === "SERVICE" ? bookingNote ?? "You can browse now. Booking isn't open yet." : "You can browse now. Buying isn't open yet."}
                </p>
              </>
            )}
          </div>
        </div>
      </div>

      <section aria-labelledby="about-heading" className="mt-12 max-w-3xl">
        <h2 id="about-heading" className="font-display text-3xl text-navy">{l.type === "SERVICE" ? "About this service" : "About this item"}</h2>
        <p className="mt-3 whitespace-pre-line text-lg leading-relaxed text-ink">{l.description}</p>
      </section>

      {l.variants.length > 0 && (
        <section aria-labelledby="options-heading" className="mt-12 max-w-3xl">
          <h2 id="options-heading" className="font-display text-3xl text-navy">Options</h2>
          <div className="mt-3 overflow-x-auto">
            <table className="min-w-full text-left">
              <caption className="sr-only">Options, prices and availability for {l.title}</caption>
              <thead>
                <tr className="border-b border-ink-soft/30 text-sm text-navy">
                  <th scope="col" className="py-2 pr-4 font-bold">Option</th>
                  <th scope="col" className="py-2 pr-4 font-bold">Price</th>
                  <th scope="col" className="py-2 font-bold">Availability</th>
                </tr>
              </thead>
              <tbody>
                {l.variants.map((v, i) => (
                  <tr key={v.label + i} className="border-b border-ink-soft/15">
                    <th scope="row" className="py-2 pr-4 font-semibold text-ink">{v.label}</th>
                    <td className="py-2 pr-4 tabular-nums text-ink">{formatCents(v.priceCents)}</td>
                    <td className="py-2 text-ink">{stockLabel(v.stock)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {s && (
        <section aria-labelledby="service-heading" className="mt-12 max-w-3xl">
          <h2 id="service-heading" className="font-display text-3xl text-navy">Service details</h2>
          <dl className="mt-3">
            <Fact term="How long">{s.duration}</Fact>
            <Fact term="Deposit">{s.deposit}</Fact>
            {s.leadTime && <Fact term="Notice needed">{s.leadTime}</Fact>}
            {(s.freeCancel || s.cancelPolicyNote) && (
              <Fact term="Cancelling">
                {s.freeCancel && <span className="block">{s.freeCancel}</span>}
                {s.cancelPolicyNote && <span className="block whitespace-pre-line">{s.cancelPolicyNote}</span>}
              </Fact>
            )}
            {(s.areas.length > 0 || s.serviceAreaNote) && (
              <Fact term="Where they work">
                {s.areas.length > 0 && <span className="block">{s.areas.join(", ")}</span>}
                {s.serviceAreaNote && <span className="block whitespace-pre-line">{s.serviceAreaNote}</span>}
              </Fact>
            )}
            {s.licenseNote && <Fact term="License details"><SellerWritten text={s.licenseNote} /></Fact>}
            {s.insuranceNote && <Fact term="Insurance details"><SellerWritten text={s.insuranceNote} /></Fact>}
          </dl>
        </section>
      )}

      {l.type === "GOODS_PHYSICAL" && (l.shipping || l.packedWithinDays !== null) && (
        <section aria-labelledby="shipping-heading" className="mt-12 max-w-3xl">
          <h2 id="shipping-heading" className="font-display text-3xl text-navy">Shipping</h2>
          <dl className="mt-3">
            {l.shipping && <Fact term="Cost">{l.shipping.flat}{l.shipping.freeOver ? ". " + l.shipping.freeOver : ""}</Fact>}
            {l.packedWithinDays !== null && <Fact term="Packed and sent">{l.packedWithinDays === 0 ? "Right away" : "Within " + l.packedWithinDays + (l.packedWithinDays === 1 ? " day" : " days")}</Fact>}
          </dl>
        </section>
      )}

      {l.returns && (
        <section aria-labelledby="returns-heading" className="mt-12 max-w-3xl">
          <h2 id="returns-heading" className="font-display text-3xl text-navy">Returns</h2>
          <ReturnTermsText returns={l.returns} className="mt-3 text-ink" />
        </section>
      )}

      <section aria-labelledby="seller-heading" className="mt-12 max-w-3xl rounded-2xl bg-cream-panel p-6">
        <h2 id="seller-heading" className="font-display text-3xl text-navy">About the seller</h2>
        <div className="mt-3 flex items-start gap-4">
          {l.seller.logoUrl && <Image src={l.seller.logoUrl} alt={l.seller.displayName + " logo"} width={64} height={64} loading="lazy" className="h-16 w-16 rounded-full object-cover" />}
          <div>
            <p className="font-bold text-ink">{l.seller.displayName}</p>
            {l.seller.bio && <p className="mt-1 whitespace-pre-line text-ink">{l.seller.bio}</p>}
            <Link href={"/market/s/" + l.seller.slug} className={"mt-2 inline-block font-bold text-navy underline underline-offset-2 " + FOCUS}>See everything from {l.seller.displayName}</Link>
          </div>
        </div>
      </section>

      {reviews && <ReviewsSection initial={reviews} slug={l.slug} />}

      <ReportListing slug={l.slug} />
    </div>
  );
};

ListingPage.getLayout = (page) => <SiteLayout>{page}</SiteLayout>;

export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  const gate = await marketGate(ctx);
  if (gate) return gate;
  const slug = typeof ctx.params?.slug === "string" ? ctx.params.slug : "";
  const includeTest = await showTestSellers(ctx.req, ctx.res);
  const data = await loadListing(slug, includeTest, { req: ctx.req, res: ctx.res, gaveUp: ctx.query.checkout === "canceled" });
  if (!data) return { notFound: true };
  const meta = await pageMeta(ctx.res, data.isTestSeller);
  const reviews = await loadListingReviews(slug, includeTest);
  // The rating goes into the structured data only when at least one review is showing.
  const jsonLd = reviews ? withAggregateRating(listingJsonLd(data.listing, meta.origin), reviews.summary) : listingJsonLd(data.listing, meta.origin);
  return { props: { meta, listing: data.listing, checkoutOpen: data.checkoutOpen, bookingOpen: data.bookingOpen, cartOptions: data.cartOptions, booking: data.booking, bookingNote: data.bookingNote, jsonLd, badges: data.badges, reviews } };
};

export default ListingPage;
