import Link from "next/link";
import type { GetServerSideProps } from "next";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { BrowseForm, Breadcrumbs, EmptyResults, FOCUS, ListingGrid, MarketHead, Pager, ResultCount, SECTION, type MetaProps } from "@/components/market/Storefront";
import { marketGate } from "@/lib/market/gate";
import { lenientSearchParams, resultCountText, type PublicCard } from "@/lib/market/storefront-core";
import { loadCategory, pageMeta, searchLimited, showTestSellers } from "@/lib/market/storefront";
import type { NextPageWithLayout } from "@/types/next";

interface Props {
  meta: MetaProps;
  category: { name: string; slug: string; parent: { name: string; slug: string } | null; children: { name: string; slug: string }[] };
  q: string | null;
  type: string | null;
  limited: boolean;
  cards: PublicCard[];
  total: number;
  page: number;
  pages: number;
}

const CategoryPage: NextPageWithLayout<Props> = ({ meta, category, q, type, limited, cards, total, page, pages }) => {
  const path = "/market/c/" + category.slug;
  return (
    <div className={SECTION + " py-10"}>
      <MarketHead
        title={category.name + " | Fixer Market"}
        description={"Browse " + category.name.toLowerCase() + " listings from the Fixer Nation community."}
        path={path}
        meta={meta}
      />
      <Breadcrumbs
        items={[
          { label: "Fixer Market", href: "/market" },
          ...(category.parent ? [{ label: category.parent.name, href: "/market/c/" + category.parent.slug }] : []),
          { label: category.name },
        ]}
      />
      <h1 className="mt-4 font-display text-4xl text-navy">{category.name}</h1>

      {category.children.length > 0 && (
        <nav aria-label={"Inside " + category.name} className="mt-4">
          <ul className="flex flex-wrap gap-3">
            {category.children.map((c) => (
              <li key={c.slug}>
                <Link href={"/market/c/" + c.slug} className={"inline-block rounded-full border-2 border-navy px-4 py-2 text-sm font-bold text-navy hover:bg-navy hover:text-white " + FOCUS}>{c.name}</Link>
              </li>
            ))}
          </ul>
        </nav>
      )}

      <div className="mt-6">
        <BrowseForm basePath={path} q={q ?? undefined} type={type ?? undefined} label={"Search in " + category.name} />
      </div>

      <section aria-labelledby="listings-heading" className="mt-8">
        <h2 id="listings-heading" className="sr-only">Listings</h2>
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
    </div>
  );
};

CategoryPage.getLayout = (page) => <SiteLayout>{page}</SiteLayout>;

export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  const gate = await marketGate(ctx);
  if (gate) return gate;
  const slug = typeof ctx.params?.slug === "string" ? ctx.params.slug : "";
  const params = lenientSearchParams(ctx.query);
  const includeTest = await showTestSellers(ctx.req, ctx.res);

  const limited = Boolean(params.q) && (await searchLimited(ctx.req));
  const data = await loadCategory(slug, limited ? { ...params, q: undefined } : params, includeTest);
  if (!data) return { notFound: true };
  if (limited) ctx.res.statusCode = 429;
  const meta = await pageMeta(ctx.res, includeTest);
  const r = limited ? { cards: [], total: 0, page: 1, pages: 1 } : data.results;
  return { props: { meta, category: data.category, q: params.q ?? null, type: params.type ?? null, limited, cards: r.cards, total: r.total, page: r.page, pages: r.pages } };
};

export default CategoryPage;
