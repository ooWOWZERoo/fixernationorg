import type { GetServerSideProps } from "next";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { PublishedDocument, type PublishedDocumentProps } from "@/components/market/PublishedDocument";
import { loadPublishedDocument } from "@/lib/market/published-document";
import type { NextPageWithLayout } from "@/types/next";

const ProtectionPage: NextPageWithLayout<PublishedDocumentProps> = (doc) => (
  <PublishedDocument
    doc={doc}
    path="/market/protection"
    description="What Fixer Market's buyer protection covers."
    testId="protection"
    other={{ href: "/market/prohibited-items", label: "Prohibited Items Policy" }}
  />
);

ProtectionPage.getLayout = (page) => <SiteLayout>{page}</SiteLayout>;

export const getServerSideProps: GetServerSideProps<PublishedDocumentProps> = (ctx) => loadPublishedDocument(ctx, "protection");

export default ProtectionPage;
