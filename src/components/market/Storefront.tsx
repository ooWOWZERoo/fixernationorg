import Head from "next/head";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/router";
import { useState, type FormEvent } from "react";
import { priceText, queryString, safeJsonLd, type PublicCard } from "@/lib/market/storefront-core";

export const FOCUS = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-navy";
export const SECTION = "mx-auto w-full max-w-6xl px-4 sm:px-6 lg:px-8";

const TYPE_OPTIONS = [
  { value: "", label: "Everything" },
  { value: "GOODS_PHYSICAL", label: "Physical items" },
  { value: "GOODS_DIGITAL", label: "Digital items" },
  { value: "SERVICE", label: "Services" },
];

export interface MetaProps {
  robots: string;
  origin: string;
}

/** Title, description, robots, canonical address and, when given, the schema.org data. */
export function MarketHead({ title, description, path, meta, jsonLd }: { title: string; description: string; path: string; meta: MetaProps; jsonLd?: unknown }) {
  const url = meta.origin + path;
  return (
    <Head>
      <title>{title}</title>
      <meta name="description" content={description} />
      <meta name="robots" content={meta.robots} />
      <link rel="canonical" href={url} />
      <meta property="og:title" content={title} />
      <meta property="og:description" content={description} />
      <meta property="og:url" content={url} />
      {jsonLd !== undefined && <script key="jsonld" type="application/ld+json" dangerouslySetInnerHTML={{ __html: safeJsonLd(jsonLd) }} />}
    </Head>
  );
}

/** A plain search form. It works without scripts; with them the page changes without a full reload. */
export function BrowseForm({ basePath, q, type, label = "Search listings" }: { basePath: string; q?: string; type?: string; label?: string }) {
  const router = useRouter();
  const [text, setText] = useState(q ?? "");
  const [kind, setKind] = useState(type ?? "");
  const idBase = basePath.replace(/[^a-z0-9]+/gi, "-");

  function submit(e: FormEvent) {
    e.preventDefault();
    router.push(basePath + queryString({ q: text.trim(), type: kind }));
  }

  return (
    <form action={basePath} method="get" role="search" aria-label={label} onSubmit={submit} className="flex flex-col gap-3 sm:flex-row sm:items-end">
      <div className="flex-1">
        <label htmlFor={idBase + "-q"} className="block text-sm font-bold text-navy">{label}</label>
        <input
          id={idBase + "-q"} name="q" type="search" maxLength={100} value={text} onChange={(e) => setText(e.target.value)}
          placeholder="What are you looking for?"
          className={"mt-1 block w-full rounded-lg border border-ink-soft/50 bg-white px-3 py-2 text-base text-ink " + FOCUS}
        />
      </div>
      <div>
        <label htmlFor={idBase + "-type"} className="block text-sm font-bold text-navy">Show</label>
        <select
          id={idBase + "-type"} name="type" value={kind} onChange={(e) => setKind(e.target.value)}
          className={"mt-1 block w-full rounded-lg border border-ink-soft/50 bg-white px-3 py-2 text-base text-ink " + FOCUS}
        >
          {TYPE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      </div>
      <button type="submit" className={"rounded-lg bg-navy px-5 py-2 text-base font-bold text-white hover:bg-navy-dark " + FOCUS}>Search</button>
    </form>
  );
}

/** Screen readers hear the new count after each search. */
export function ResultCount({ text }: { text: string }) {
  return <p role="status" aria-live="polite" className="text-sm font-semibold text-ink-soft">{text}</p>;
}

export function EmptyResults({ searching, clearHref }: { searching: boolean; clearHref: string }) {
  return (
    <div className="rounded-2xl border border-dashed border-ink-soft/40 bg-white px-6 py-12 text-center">
      <p className="font-display text-2xl text-navy">{searching ? "No listings match that search." : "No listings here yet."}</p>
      <p className="mt-2 text-ink-soft">
        {searching ? "Try fewer words, or pick a category." : "New ones appear once our team approves them."}
      </p>
      {searching && <Link href={clearHref} className={"mt-4 inline-block font-bold text-navy underline underline-offset-2 " + FOCUS}>Clear the search</Link>}
    </div>
  );
}

export function ListingGrid({ cards, level = 2 }: { cards: PublicCard[]; level?: 2 | 3 }) {
  const Heading = ("h" + level) as "h2" | "h3";
  return (
    <ul className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-4">
      {cards.map((c) => (
        <li key={c.slug} className="relative flex flex-col overflow-hidden rounded-[18px] bg-white shadow-[0_16px_34px_-22px_rgba(20,40,56,0.28)] focus-within:ring-2 focus-within:ring-navy">
          <div className="flex items-center justify-center bg-cream-panel" style={{ aspectRatio: "4/3" }}>
            {c.imageUrl ? (
              <Image src={c.imageUrl} alt={c.title} width={400} height={300} loading="lazy" className="h-full w-full object-cover" />
            ) : (
              <span aria-hidden="true" className="text-sm font-semibold text-ink-soft">No photo yet</span>
            )}
          </div>
          <div className="flex flex-1 flex-col gap-1 p-4">
            <span className="text-xs font-extrabold uppercase tracking-wider text-ink-soft">{c.type === "SERVICE" ? "Service" : c.categoryName}</span>
            <Heading className="text-base font-extrabold leading-snug text-navy">
              <Link href={"/market/l/" + c.slug} className="after:absolute after:inset-0 hover:underline focus-visible:outline-none">{c.title}</Link>
            </Heading>
            <p className="text-lg font-bold tabular-nums text-ink">{priceText(c.minCents, c.maxCents)}</p>
            <p className="mt-auto pt-1 text-sm text-ink-soft">
              by <Link href={"/market/s/" + c.sellerSlug} className={"relative z-10 font-semibold underline underline-offset-2 " + FOCUS}>{c.sellerName}</Link>
            </p>
          </div>
        </li>
      ))}
    </ul>
  );
}

export function Pager({ basePath, params, page, pages }: { basePath: string; params: { q?: string; type?: string }; page: number; pages: number }) {
  if (pages <= 1) return null;
  const href = (p: number) => basePath + queryString({ q: params.q, type: params.type, page: p > 1 ? p : null });
  const link = "rounded-lg border-2 border-navy px-4 py-2 text-sm font-bold text-navy hover:bg-navy hover:text-white " + FOCUS;
  return (
    <nav aria-label="More results" className="mt-8 flex items-center justify-between gap-4">
      {page > 1 ? <Link href={href(page - 1)} rel="prev" className={link}>Previous</Link> : <span aria-hidden="true" />}
      <span className="text-sm font-semibold text-ink-soft">Page {page} of {pages}</span>
      {page < pages ? <Link href={href(page + 1)} rel="next" className={link}>Next</Link> : <span aria-hidden="true" />}
    </nav>
  );
}

export function Breadcrumbs({ items }: { items: { label: string; href?: string }[] }) {
  return (
    <nav aria-label="Breadcrumb" className="text-sm text-ink-soft">
      <ol className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {items.map((it, i) => (
          <li key={it.label + i} className="flex items-center gap-2">
            {i > 0 && <span aria-hidden="true">/</span>}
            {it.href ? <Link href={it.href} className={"font-semibold underline underline-offset-2 " + FOCUS}>{it.label}</Link> : <span aria-current="page" className="font-semibold text-ink">{it.label}</span>}
          </li>
        ))}
      </ol>
    </nav>
  );
}
