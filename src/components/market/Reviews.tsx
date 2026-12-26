import Link from "next/link";
import { useId, useState } from "react";
import { FOCUS } from "@/components/market/Storefront";
import { starsText, summaryText } from "@/lib/market/review-core";
import type { PublicReview, ReviewPage } from "@/lib/market/reviews";

/** Filled and empty stars. The words are what screen readers and search engines get. */
export function Stars({ rating, size = 18 }: { rating: number; size?: number }) {
  return (
    <span role="img" aria-label={starsText(Math.round(rating))} className="inline-flex gap-0.5 align-middle">
      {[1, 2, 3, 4, 5].map((n) => (
        <svg key={n} width={size} height={size} viewBox="0 0 20 20" aria-hidden="true" className={n <= Math.round(rating) ? "text-amber" : "text-ink-soft/30"}>
          <path fill="currentColor" d="M10 1.5l2.6 5.6 6.1.7-4.5 4.2 1.2 6L10 15l-5.4 3 1.2-6L1.3 7.8l6.1-.7z" />
        </svg>
      ))}
    </span>
  );
}

const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

function Review({ r }: { r: PublicReview }) {
  return (
    <li className="border-t border-ink-soft/20 py-5" data-testid="public-review">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Stars rating={r.rating} />
        {r.title && <h3 className="font-bold text-ink">{r.title}</h3>}
      </div>
      <p className="mt-1 text-sm text-ink-soft">
        {r.author} <span aria-hidden="true">&middot;</span> <time dateTime={r.createdAt}>{day(r.createdAt)}</time>{r.edited && " (edited)"}{" "}
        <span aria-hidden="true">&middot;</span> <span className="font-semibold text-forest">Verified purchase</span>
      </p>
      {r.listing && <p className="mt-1 text-sm text-ink-soft">On <Link href={"/market/l/" + r.listing.slug} className={"font-semibold text-navy underline underline-offset-2 " + FOCUS}>{r.listing.title}</Link></p>}
      <p className="mt-2 whitespace-pre-line text-ink">{r.body}</p>
      {r.reply && (
        <div className="mt-3 rounded-lg bg-cream-panel p-3" data-testid="shop-reply">
          <p className="text-sm font-bold text-navy">Reply from the shop</p>
          <p className="mt-1 whitespace-pre-line text-ink">{r.reply.body}</p>
        </div>
      )}
    </li>
  );
}

/**
 * Reviews on a listing page or a shop page. The count is always shown, and no average is shown without it.
 * `slug` turns on "Show more" for a listing. Text is plain: React escapes it.
 */
export function ReviewsSection({ initial, slug }: { initial: ReviewPage; slug?: string }) {
  const uid = useId();
  const [reviews, setReviews] = useState(initial.reviews);
  const [page, setPage] = useState(initial.page);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { summary } = initial;

  async function more() {
    if (!slug) return;
    setBusy(true);
    setError(null);
    try {
      const r = await fetch("/api/market/listings/" + encodeURIComponent(slug) + "/reviews?page=" + (page + 1));
      const j = (await r.json().catch(() => null)) as ReviewPage | null;
      if (r.ok && j) {
        setReviews((all) => [...all, ...j.reviews.filter((n) => !all.some((o) => o.id === n.id))]);
        setPage(j.page);
      } else setError("We couldn't load more reviews. Try again in a moment.");
    } catch {
      setError("We couldn't reach the server. Check your connection and try again.");
    }
    setBusy(false);
  }

  return (
    <section aria-labelledby={uid + "-h"} className="mt-12 max-w-3xl" data-testid="reviews">
      <h2 id={uid + "-h"} className="font-display text-3xl text-navy">Reviews</h2>
      <p className="mt-2 flex flex-wrap items-center gap-2 text-ink" data-testid="review-summary">
        {summary.average !== null && <Stars rating={summary.average} size={22} />}
        <span className="font-bold">{summaryText(summary)}</span>
      </p>
      <p className="mt-1 text-sm text-ink-soft">Each review is from a buyer whose order we confirmed. Shops can reply to a review, but they can&apos;t remove one.</p>
      {summary.count === 0 ? (
        <p className="mt-4 text-ink" data-testid="no-reviews">Nobody has reviewed this yet.</p>
      ) : (
        <ul className="mt-4" aria-label="Reviews">{reviews.map((r) => <Review key={r.id} r={r} />)}</ul>
      )}
      {slug && page < initial.pages && (
        <div className="mt-2">
          <button type="button" onClick={() => void more()} disabled={busy} className={"rounded-lg border border-navy/20 bg-white px-4 py-2 text-sm font-semibold text-navy disabled:opacity-60 " + FOCUS}>{busy ? "Loading..." : "Show more reviews"}</button>
          {error && <p role="alert" className="mt-2 text-sm font-semibold text-red-700">{error}</p>}
        </div>
      )}
      {!slug && summary.count > reviews.length && <p className="mt-3 text-sm text-ink-soft">Showing the latest {reviews.length} of {summary.count} reviews.</p>}
    </section>
  );
}
