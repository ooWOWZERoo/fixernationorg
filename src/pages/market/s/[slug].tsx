import Image from "next/image";
import type { GetServerSideProps } from "next";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { CredentialBadges } from "@/components/market/CredentialBadges";
import { ReviewsSection } from "@/components/market/Reviews";
import { BrowseForm, Breadcrumbs, EmptyResults, ListingGrid, MarketHead, Pager, ResultCount, SECTION, type MetaProps } from "@/components/market/Storefront";
import type { Badge } from "@/lib/market/credential-rules";
import { marketGate } from "@/lib/market/gate";
import { loadSellerReviews, type ReviewPage } from "@/lib/market/reviews";
import { lenientSearchParams, resultCountText, type PublicCard } from "@/lib/market/storefront-core";
import { loadSeller, pageMeta, searchLimited, showTestSellers } from "@/lib/market/storefront";
import type { NextPageWithLayout } from "@/types/next";

interface Props {
  meta: MetaProps;
  seller: { displayName: string; slug: string; bio: string | null; logoUrl: string | null };
  q: string | null;
  type: string | null;
  limited: boolean;
  cards: PublicCard[];
  total: number;
  page: number;
  pages: number;
  badges: Badge[];
  /** Null while reviews are off. */
  reviews: ReviewPage | null;
}

const SellerStorePage: NextPageWithLayout<Props> = ({ meta, seller, q, type, limited, cards, total, page, pages, badges, reviews }) => {
  const path = "/market/s/" + seller.slug;
  return (
    <div className={SECTION + " py-10"}>
      <MarketHead
        title={seller.displayName + " | Fixer Market"}
        description={(seller.bio ?? "Listings from " + seller.displayName + " on Fixer Market.").replace(/\s+/g, " ").trim().slice(0, 155)}
        path={path}
        meta={meta}
      />
      <Breadcrumbs items={[{ label: "Fixer Market", href: "/market" }, { label: seller.displayName }]} />
      <div className="mt-4 flex items-start gap-4">
        {seller.logoUrl && <Image src={seller.logoUrl} alt={seller.displayName + " logo"} width={80} height={80} className="h-20 w-20 rounded-full object-cover" />}
        <div>
          <h1 className="font-display text-4xl text-navy">{seller.displayName}</h1>
          {seller.bio && <p className="mt-2 max-w-3xl whitespace-pre-line text-lg text-ink">{seller.bio}</p>}
          {badges.length > 0 && <div className="mt-3"><CredentialBadges badges={badges} /></div>}
        </div>
      </div>

      <div className="mt-6">
        <BrowseForm basePath={path} q={q ?? undefined} type={type ?? undefined} label={"Search " + seller.displayName} />
      </div>

      <section aria-labelledby="listings-heading" className="mt-8">
        <h2 id="listings-heading" className="sr-only">Listings from {seller.displayName}</h2>
        {limited ? (
          <p role="alert" className="rounded-lg bg-cream-panel px-4 py-3 text-ink">That&apos;s a lot of searches. Wait a minute, then try again.</p>
        ) : (
          <>
            <ResultCount text={resultCountText(total, q ?? undefined)} />
            <div className="mt-4">{cards.length > 0 ? <ListingGrid cards={cards} level={3} /> : <EmptyResults searching={Boolean(q || type)} clearHref={path} />}</div>
            <Pager basePath={path} params={{ q: q ?? undefined, type: type ?? undefined }} page={page} pages={pages} />
          </>
        )}
      </section>

      {reviews && <ReviewsSection initial={reviews} />}
    </div>
  );
};

SellerStorePage.getLayout = (page) => <SiteLayout>{page}</SiteLayout>;

export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  const gate = await marketGate(ctx);
  if (gate) return gate;
  const slug = typeof ctx.params?.slug === "string" ? ctx.params.slug : "";
  const params = lenientSearchParams(ctx.query);
  const includeTest = await showTestSellers(ctx.req, ctx.res);

  const limited = Boolean(params.q) && (await searchLimited(ctx.req));
  const data = await loadSeller(slug, limited ? { ...params, q: undefined } : params, includeTest);
  if (!data) return { notFound: true };
  if (limited) ctx.res.statusCode = 429;
  const meta = await pageMeta(ctx.res, data.isTestSeller);
  const r = limited ? { cards: [], total: 0, page: 1, pages: 1 } : data.results;
  return { props: { meta, seller: data.seller, q: params.q ?? null, type: params.type ?? null, limited, cards: r.cards, total: r.total, page: r.page, pages: r.pages, badges: data.badges, reviews: await loadSellerReviews(slug, includeTest) } };
};

export default SellerStorePage;
