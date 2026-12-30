import type { GetServerSideProps } from "next";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { PublishedDocument, type PublishedDocumentProps } from "@/components/market/PublishedDocument";
import { loadPublishedDocument } from "@/lib/market/published-document";
import type { NextPageWithLayout } from "@/types/next";

const ProhibitedItemsPage: NextPageWithLayout<PublishedDocumentProps> = (doc) => (
  <PublishedDocument
    doc={doc}
    path="/market/prohibited-items"
    description="What you can't sell on Fixer Market, and what needs our approval first."
    testId="prohibited-items"
    other={{ href: "/market/protection", label: "Buyer protection" }}
  />
);

ProhibitedItemsPage.getLayout = (page) => <SiteLayout>{page}</SiteLayout>;

export const getServerSideProps: GetServerSideProps<PublishedDocumentProps> = (ctx) => loadPublishedDocument(ctx, "prohibited");

export default ProhibitedItemsPage;
