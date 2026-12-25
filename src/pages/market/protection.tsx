import type { GetServerSideProps } from "next";
import { DraftBadge, When } from "@/components/admin/market/ui";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { MarketHead, SECTION, type MetaProps } from "@/components/market/Storefront";
import { latestProtection } from "@/lib/market/documents";
import { isDraftLabelled } from "@/lib/market/draft-label";
import { marketGate } from "@/lib/market/gate";
import { pageMeta } from "@/lib/market/storefront";
import type { NextPageWithLayout } from "@/types/next";

interface Props {
  meta: MetaProps;
  title: string;
  body: string;
  version: number;
  publishedAt: string | null;
  draft: boolean;
}

const ProtectionPage: NextPageWithLayout<Props> = ({ meta, title, body, version, publishedAt, draft }) => (
  <article className={SECTION + " py-10"} data-testid="protection">
    <MarketHead title={title + " | Fixer Market"} description="What Fixer Market's buyer protection covers." path="/market/protection" meta={meta} />
    <div className="mx-auto max-w-3xl">
      {draft && <DraftBadge />}
      <h1 className="mt-3 font-display text-3xl font-normal text-navy sm:text-4xl">{title}</h1>
      <p className="mt-2 text-sm text-ink-soft">Version {version}{publishedAt && <>, published <When value={publishedAt} /></>}</p>
      <div className="mt-6 whitespace-pre-wrap break-words leading-relaxed text-ink">{body}</div>
    </div>
  </article>
);

ProtectionPage.getLayout = (page) => <SiteLayout>{page}</SiteLayout>;

// Only the published text, and never a draft on the production site. With nothing to show, the page doesn't exist.
export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  const gate = await marketGate(ctx);
  if (gate) return gate;
  const doc = await latestProtection();
  if (!doc) return { notFound: true };
  const draft = isDraftLabelled(doc.body) || isDraftLabelled(doc.title);
  return { props: { meta: await pageMeta(ctx.res, draft), title: doc.title, body: doc.body, version: doc.version, publishedAt: doc.publishedAt?.toISOString() ?? null, draft } };
};

export default ProtectionPage;
