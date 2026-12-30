import Link from "next/link";
import { DraftBadge, When } from "@/components/admin/market/ui";
import { FOCUS, MarketHead, SECTION, type MetaProps } from "./Storefront";

export interface PublishedDocumentProps {
  meta: MetaProps;
  title: string;
  body: string;
  version: number;
  publishedAt: string | null;
  draft: boolean;
  /** Whether the page in `other` exists right now. */
  otherPublished: boolean;
}

/** A published document as plain text, with links to the market and to the other document's page. */
export function PublishedDocument({ doc, path, description, testId, other }: {
  doc: PublishedDocumentProps;
  path: string;
  description: string;
  testId: string;
  other: { href: string; label: string };
}) {
  const link = "font-semibold text-navy underline underline-offset-2 " + FOCUS;
  return (
    <article className={SECTION + " py-10"} data-testid={testId}>
      <MarketHead title={doc.title + " | Fixer Market"} description={description} path={path} meta={doc.meta} />
      <div className="mx-auto max-w-3xl">
        {doc.draft && <DraftBadge />}
        <h1 className="mt-3 font-display text-3xl font-normal text-navy sm:text-4xl">{doc.title}</h1>
        <p className="mt-2 text-sm text-ink-soft">Version {doc.version}{doc.publishedAt && <>, published <When value={doc.publishedAt} /></>}</p>
        <div className="mt-6 whitespace-pre-wrap break-words leading-relaxed text-ink">{doc.body}</div>
        <nav aria-label="More from Fixer Market" className="mt-10 border-t border-navy/10 pt-5 text-sm">
          <ul className="flex flex-wrap gap-x-6 gap-y-2">
            <li><Link href="/market" className={link}>Back to Fixer Market</Link></li>
            {doc.otherPublished && <li><Link href={other.href} className={link}>{other.label}</Link></li>}
          </ul>
        </nav>
      </div>
    </article>
  );
}
