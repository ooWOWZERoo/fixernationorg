import Head from "next/head";
import { useRouter } from "next/router";
import { useState } from "react";
import type { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { AccountNav } from "@/components/account/AccountNav";
import { SimulatedBadge, When, apiRequest } from "@/components/admin/market/ui";
import { FormMessage, StatusChip } from "@/components/dashboard/parts";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { Stars } from "@/components/market/Reviews";
import { sellerCard, sellerHelp, sellerInput, sellerLabel, sellerPrimaryBtn, sellerQuietBtn } from "@/components/market/seller-ui";
import { authOptions } from "@/lib/auth";
import { marketGate } from "@/lib/market/gate";
import { BODY, CODE_LABEL, REVIEW_CODES, TITLE_MAX, starsText } from "@/lib/market/review-core";
import { loadBuyerReviews, type MyReview, type ToReview } from "@/lib/market/reviews";
import type { NextPageWithLayout } from "@/types/next";

interface Props {
  /** Reviews aren't open yet: a policy value is unset. */
  off: boolean;
  toReview: ToReview[];
  mine: MyReview[];
  startLineId: string | null;
  windowDays: number;
  editWindowDays: number;
}

const STATUS = {
  PENDING: { tone: "watch", text: "Waiting for a check" },
  PUBLISHED: { tone: "ok", text: "Showing on the listing" },
  REJECTED: { tone: "action", text: "Not published" },
  REMOVED: { tone: "action", text: "Taken down" },
} as const;

function StarPicker({ value, onChange, disabled }: { value: number; onChange: (n: number) => void; disabled: boolean }) {
  return (
    <fieldset disabled={disabled} className="mt-1">
      <legend className={sellerLabel}>Your rating</legend>
      <div className="flex flex-wrap gap-2">
        {[1, 2, 3, 4, 5].map((n) => (
          <label key={n} className={"cursor-pointer rounded-lg border px-3 py-2 text-sm font-semibold " + (value === n ? "border-navy bg-navy text-white" : "border-navy/20 bg-white text-navy")}>
            <input type="radio" name="rating" value={n} checked={value === n} onChange={() => onChange(n)} className="sr-only" />
            {n} {n === 1 ? "star" : "stars"}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function ReviewForm({ initial, submitLabel, busy, error, onSubmit, onCancel }: {
  initial: { rating: number; title: string; body: string };
  submitLabel: string;
  busy: boolean;
  error: string | null;
  onSubmit: (v: { rating: number; title: string; body: string }) => void;
  onCancel?: () => void;
}) {
  const [rating, setRating] = useState(initial.rating);
  const [title, setTitle] = useState(initial.title);
  const [body, setBody] = useState(initial.body);
  return (
    <form onSubmit={(e) => { e.preventDefault(); onSubmit({ rating, title, body }); }} className="mt-4 space-y-4" data-testid="review-form">
      <StarPicker value={rating} onChange={setRating} disabled={busy} />
      <label className="block"><span className={sellerLabel}>Title (optional)</span>
        <input className={sellerInput} maxLength={TITLE_MAX} value={title} onChange={(e) => setTitle(e.target.value)} disabled={busy} />
      </label>
      <label className="block"><span className={sellerLabel}>Your review</span>
        <textarea className={sellerInput} rows={6} maxLength={BODY.max} value={body} onChange={(e) => setBody(e.target.value)} disabled={busy} />
        <span className={sellerHelp + " block"}>
          Plain words only. Links and web addresses aren&apos;t allowed. Please leave out phone numbers, addresses and full names. We can only turn a review down for personal information, abusive or obscene language, discrimination, something clearly false or misleading, a suspected fake, or something unrelated to what you bought. Never for being critical.
        </span>
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" className={sellerPrimaryBtn} disabled={busy || rating < 1}>{busy ? "Saving..." : submitLabel}</button>
        {onCancel && <button type="button" className={sellerQuietBtn} onClick={onCancel} disabled={busy}>Cancel</button>}
      </div>
      <div aria-live="polite">{error && <FormMessage ok={false}>{error}</FormMessage>}</div>
    </form>
  );
}

const MarketReviewsPage: NextPageWithLayout<Props> = ({ off, toReview, mine, startLineId, windowDays, editWindowDays }) => {
  const router = useRouter();
  const [lineId, setLineId] = useState<string | null>(startLineId && toReview.some((l) => l.lineId === startLineId) ? startLineId : null);
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send(url: string, method: "POST" | "PATCH", body: unknown) {
    setBusy(true);
    setError(null);
    const res = await apiRequest<{ status: string }>(url, { method, body });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setLineId(null);
    setEditing(null);
    await router.replace(router.asPath);
  }

  return (
    <section className="px-4 py-10 sm:px-6 lg:px-8 xl:px-10">
      <Head>
        <title>Your reviews | Fixer Nation</title>
        <meta name="robots" content="noindex,nofollow" />
      </Head>
      <AccountNav />
      <div className="mx-auto max-w-3xl">
        <h1 className="mt-6 font-display text-3xl font-normal text-navy">Your reviews</h1>
        {off ? (
          <div className={sellerCard + " mt-4"} data-testid="reviews-not-open">
            <p className="font-bold text-navy">Reviews aren&apos;t open yet</p>
            <p className="mt-1 text-sm text-ink-soft">We&apos;ll let you know when you can review what you bought.</p>
          </div>
        ) : (<>
        <p className="mt-2 text-ink">
          You can review what you bought on Fixer Market for {windowDays} {windowDays === 1 ? "day" : "days"} after it arrives or the work is done. A refund doesn&apos;t change that.
        </p>

        <h2 className="mt-8 font-display text-2xl font-normal text-navy">Ready for a review</h2>
        {toReview.length === 0 ? (
          <div className={sellerCard + " mt-3"} data-testid="nothing-to-review">
            <p className="font-bold text-navy">Nothing to review right now</p>
            <p className="mt-1 text-sm text-ink-soft">Once something you bought has been delivered, or a booking is done, it shows up here.</p>
          </div>
        ) : (
          <ul className="mt-3 space-y-4" aria-label="Ready for a review">
            {toReview.map((l) => (
              <li key={l.lineId} className={sellerCard} data-testid="to-review">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="font-bold text-navy">{l.title}</p>
                    <p className="text-sm text-ink-soft">From {l.shop}. You can review it until <When value={l.closesAt} />.</p>
                  </div>
                  {lineId !== l.lineId && <button type="button" className={sellerPrimaryBtn} onClick={() => { setLineId(l.lineId); setError(null); }}>Write a review</button>}
                </div>
                {lineId === l.lineId && (
                  <ReviewForm initial={{ rating: 0, title: "", body: "" }} submitLabel="Post my review" busy={busy} error={error} onSubmit={(v) => void send("/api/market/reviews", "POST", { lineId: l.lineId, rating: v.rating, title: v.title, body: v.body })} onCancel={() => setLineId(null)} />
                )}
              </li>
            ))}
          </ul>
        )}

        <h2 className="mt-10 font-display text-2xl font-normal text-navy">Reviews you&apos;ve written</h2>
        {mine.length === 0 ? (
          <p className="mt-3 text-sm text-ink-soft" data-testid="no-reviews-yet">You haven&apos;t written any yet.</p>
        ) : (
          <ul className="mt-3 space-y-4" aria-label="Reviews you've written">
            {mine.map((r) => (
              <li key={r.id} className={sellerCard} data-testid="my-review">
                <p className="flex flex-wrap items-center gap-2 text-sm text-ink-soft"><StatusChip tone={STATUS[r.status].tone}>{STATUS[r.status].text}</StatusChip>{r.simulated && <SimulatedBadge />}<When value={r.createdAt} /></p>
                <p className="mt-2 font-bold text-navy">{r.listing} <span className="font-normal text-ink-soft">from {r.shop}</span></p>
                {editing === r.id ? (
                  <ReviewForm initial={{ rating: r.rating, title: r.title ?? "", body: r.body }} submitLabel="Save my change" busy={busy} error={error} onSubmit={(v) => void send("/api/market/reviews/" + encodeURIComponent(r.id), "PATCH", v)} onCancel={() => setEditing(null)} />
                ) : (
                  <>
                    <p className="mt-2 flex flex-wrap items-center gap-2"><Stars rating={r.rating} /><span className="sr-only">{starsText(r.rating)}</span>{r.title && <span className="font-semibold text-ink">{r.title}</span>}</p>
                    <p className="mt-1 whitespace-pre-line text-ink">{r.body}</p>
                    {r.reason && <p className="mt-2 text-sm font-semibold text-ink" data-testid="review-reason">{r.status === "REMOVED" ? "We took it down." : "We didn't publish it."} {r.reason}</p>}
                    {r.reply && <p className="mt-2 rounded-lg bg-cream-panel p-3 text-sm text-ink"><span className="font-bold text-navy">Reply from the shop: </span>{r.reply}</p>}
                    {r.status === "PENDING" && <p className="mt-2 text-sm text-ink-soft">We check each review before it shows. It will appear on the listing once we have.</p>}
                    {r.canEdit && (
                      <div className="mt-3">
                        <button type="button" className={sellerQuietBtn} onClick={() => { setEditing(r.id); setError(null); }}>Change my review</button>
                        <p className={sellerHelp}>You can change it once{r.editUntil && <>, until <When value={r.editUntil} /></>}. We&apos;ll check it again after you do.</p>
                      </div>
                    )}
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
        <p className="mt-6 text-xs text-ink-soft">
          Review changes are open for {editWindowDays} {editWindowDays === 1 ? "day" : "days"} after you post. Reasons we can turn a review down: {REVIEW_CODES.map((c) => CODE_LABEL[c].toLowerCase()).join(", ")}.
        </p>
        </>)}
      </div>
    </section>
  );
};

MarketReviewsPage.getLayout = (page) => <SiteLayout>{page}</SiteLayout>;

export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  ctx.res.setHeader("Cache-Control", "private, no-store");
  const gate = await marketGate(ctx);
  if (gate) return gate;
  const session = await getServerSession(ctx.req, ctx.res, authOptions);
  if (!session?.user?.id) return { redirect: { destination: "/signin?callbackUrl=" + encodeURIComponent(ctx.resolvedUrl), permanent: false } };
  const data = await loadBuyerReviews(session.user.id);
  if (!data) return { props: { off: true, toReview: [], mine: [], startLineId: null, windowDays: 0, editWindowDays: 0 } };
  const line = typeof ctx.query.line === "string" ? ctx.query.line.slice(0, 64) : null;
  return { props: { off: false, toReview: data.toReview, mine: data.mine, startLineId: line, windowDays: data.policy.windowDays, editWindowDays: data.policy.editWindowDays } };
};

export default MarketReviewsPage;
