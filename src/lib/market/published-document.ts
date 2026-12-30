// The public pages that show a published document: buyer protection and the Prohibited Items Policy.
import type { GetServerSidePropsContext, GetServerSidePropsResult } from "next";
import type { PublishedDocumentProps } from "@/components/market/PublishedDocument";
import { latestProhibitedPolicy, latestProtection } from "./documents";
import { isDraftLabelled } from "./draft-label";
import { marketGate } from "./gate";
import { pageMeta } from "./storefront";

/**
 * Only the published text, and never a draft on the production site. With nothing to show, the page doesn't exist.
 * `otherPublished` says whether the other document's page exists, so neither page links to a missing one.
 */
export async function loadPublishedDocument(ctx: GetServerSidePropsContext, which: "protection" | "prohibited"): Promise<GetServerSidePropsResult<PublishedDocumentProps>> {
  const gate = await marketGate(ctx);
  if (gate) return gate;
  const [protection, prohibited] = await Promise.all([latestProtection(), latestProhibitedPolicy()]);
  const [doc, other] = which === "protection" ? [protection, prohibited] : [prohibited, protection];
  if (!doc) return { notFound: true };
  const draft = isDraftLabelled(doc.body) || isDraftLabelled(doc.title);
  return {
    props: {
      meta: await pageMeta(ctx.res, draft), title: doc.title, body: doc.body, version: doc.version,
      publishedAt: doc.publishedAt?.toISOString() ?? null, draft, otherPublished: other !== null,
    },
  };
}
