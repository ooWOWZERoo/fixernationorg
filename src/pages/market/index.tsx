import Link from "next/link";
import type { GetServerSideProps } from "next";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { PublicPageHero } from "@/components/layout/PublicPageHero";
import { MarketCartLink } from "@/components/market/AddToCart";
import { BrowseForm, EmptyResults, FOCUS, ListingGrid, MarketHead, Pager, ResultCount, SECTION, type MetaProps } from "@/components/market/Storefront";
import { isCheckoutEnabled } from "@/lib/market/flags";
import { marketGate } from "@/lib/market/gate";
import { lenientSearchParams, resultCountText, type PublicCard } from "@/lib/market/storefront-core";
import { loadHome, pageMeta, searchLimited, searchPublic, showTestSellers } from "@/lib/market/storefront";
import type { NextPageWithLayout } from "@/types/next";

interface Props {
  meta: MetaProps;
  checkoutOpen: boolean;
  q: string | null;
  type: string | null;
  searching: boolean;
  limited: boolean;
  categories: { name: string; slug: string }[];
  cards: PublicCard[];
  total: number;
  page: number;
  pages: number;
}

const MarketPage: NextPageWithLayout<Props> = ({ meta, checkoutOpen, q, type, searching, limited, categories, cards, total, page, pages }) => (
  <>
    <MarketHead
      title="Fixer Market | Fixer Nation"
      description="Goods and local services from people in the Fixer Nation community. Our team reviews every listing before it goes up."
      path="/market"
      meta={meta}
    />
    <PublicPageHero
      label="Fixer Market"
      title="Buy from people in the Fixer Nation community."
      description="Goods and local services from people in our community. Our team reviews every listing before it goes up."
    />
    <div className={SECTION + " py-10"}>
      {checkoutOpen && <p className="mb-4 text-right"><MarketCartLink /></p>}
      <BrowseForm basePath="/market" q={q ?? undefined} type={type ?? undefined} />

      {searching ? (
        <section aria-labelledby="results-heading" className="mt-8">
          <h2 id="results-heading" className="mb-2 font-display text-3xl text-navy">Search results</h2>
          {limited ? (
            <p role="alert" className="rounded-lg bg-cream-panel px-4 py-3 text-ink">That&apos;s a lot of searches. Wait a minute, then try again.</p>
          ) : (
            <>
              <ResultCount text={resultCountText(total, q ?? undefined)} />
              <div className="mt-4">
                {cards.length > 0 ? <ListingGrid cards={cards} level={3} /> : <EmptyResults searching clearHref="/market" />}
              </div>
              <Pager basePath="/market" params={{ q: q ?? undefined, type: type ?? undefined }} page={page} pages={pages} />
            </>
          )}
        </section>
      ) : (
        <>
          {categories.length > 0 && (
            <section aria-labelledby="categories-heading" className="mt-10">
              <h2 id="categories-heading" className="mb-4 font-display text-3xl text-navy">Browse by category</h2>
              <ul className="flex flex-wrap gap-3">
                {categories.map((c) => (
                  <li key={c.slug}>
                    <Link href={"/market/c/" + c.slug} className={"inline-block rounded-full border-2 border-navy px-4 py-2 text-sm font-bold text-navy hover:bg-navy hover:text-white " + FOCUS}>{c.name}</Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <section aria-labelledby="newest-heading" className="mt-10">
            <h2 id="newest-heading" className="mb-4 font-display text-3xl text-navy">Just added</h2>
            {cards.length > 0 ? <ListingGrid cards={cards} level={3} /> : <EmptyResults searching={false} clearHref="/market" />}
          </section>
        </>
      )}
    </div>
  </>
);

MarketPage.getLayout = (page) => <SiteLayout>{page}</SiteLayout>;

export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  const gate = await marketGate(ctx);
  if (gate) return gate;

  const params = lenientSearchParams(ctx.query);
  const includeTest = await showTestSellers(ctx.req, ctx.res);
  const meta = await pageMeta(ctx.res, includeTest);
  const searching = Boolean(params.q || params.type || params.page);
  const base = { meta, checkoutOpen: await isCheckoutEnabled(), q: params.q ?? null, type: params.type ?? null, searching, limited: false, categories: [], cards: [], total: 0, page: 1, pages: 1 };

  if (!searching) {
    const home = await loadHome(includeTest);
    return { props: { ...base, categories: home.categories, cards: home.newest } };
  }
  // Free-text searches count against the same per-IP limit as the search API.
  if (params.q && (await searchLimited(ctx.req))) {
    ctx.res.statusCode = 429;
    return { props: { ...base, limited: true } };
  }
  const r = await searchPublic(params, includeTest);
  return { props: { ...base, cards: r.cards, total: r.total, page: r.page, pages: r.pages } };
};

export default MarketPage;
