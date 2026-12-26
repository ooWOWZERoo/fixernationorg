import Link from "next/link";
import { useRouter } from "next/router";
import { useState } from "react";
import type { GetServerSideProps } from "next";
import { When, apiRequest } from "@/components/admin/market/ui";
import { FormMessage, StatusChip } from "@/components/dashboard/parts";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { Stars } from "@/components/market/Reviews";
import { SellerShell, sellerCard, sellerHelp, sellerInput, sellerLabel, sellerPrimaryBtn, sellerQuietBtn, sellerUrl } from "@/components/market/seller-ui";
import { pageParam } from "@/lib/market/case-api";
import { CODE_LABEL, REPLY_MAX, REVIEW_CODES, type ReviewCode } from "@/lib/market/review-core";
import { loadShopReviews, type SellerReviewRow } from "@/lib/market/reviews";
import { CHOOSE_FIRST, loadSellerPage } from "@/lib/market/seller-page";
import type { NextPageWithLayout } from "@/types/next";

interface Props {
  off: boolean;
  sellerId: string;
  isTest: boolean;
  canWrite: boolean;
  repliesOn: boolean;
  rows: SellerReviewRow[];
  page: number;
  pages: number;
}

const REPLY_STATUS = { PENDING: "Waiting for a check", PUBLISHED: "Showing", REJECTED: "Not published", REMOVED: "Taken down" } as const;

function Row({ r, sellerId, canWrite, repliesOn }: { r: SellerReviewRow; sellerId: string; canWrite: boolean; repliesOn: boolean }) {
  const router = useRouter();
  const [mode, setMode] = useState<"reply" | "report" | null>(null);
  const [text, setText] = useState("");
  const [reason, setReason] = useState<ReviewCode | "">("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send() {
    if (!mode) return;
    setBusy(true);
    setError(null);
    const url = sellerUrl("/api/market/seller/reviews/" + encodeURIComponent(r.id) + "/" + mode, sellerId);
    const res = await apiRequest<unknown>(url, { method: "POST", body: mode === "reply" ? { body: text } : { reason, note: text.trim() || undefined } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setMode(null);
    setText("");
    await router.replace(router.asPath);
  }

  return (
    <li className={sellerCard} data-testid="shop-review">
      <p className="flex flex-wrap items-center gap-2"><Stars rating={r.rating} />{r.title && <span className="font-semibold text-ink">{r.title}</span>}</p>
      <p className="mt-1 text-sm text-ink-soft">{r.author}, on {r.listing}, <When value={r.createdAt} /></p>
      <p className="mt-2 whitespace-pre-line text-ink">{r.body}</p>
      {r.reply && (
        <p className="mt-3 rounded-lg bg-cream-panel p-3 text-sm text-ink">
          <span className="font-bold text-navy">Your reply </span><StatusChip tone={r.reply.status === "PUBLISHED" ? "ok" : r.reply.status === "PENDING" ? "watch" : "action"}>{REPLY_STATUS[r.reply.status]}</StatusChip>
          <span className="mt-1 block whitespace-pre-line">{r.reply.body}</span>
          {r.reply.reason && <span className="mt-1 block font-semibold">{r.reply.reason}</span>}
        </p>
      )}
      {r.reported && <p className="mt-2 text-sm text-ink-soft" data-testid="already-reported">You've reported this review. Our team will look at it.</p>}
      {canWrite && mode === null && (
        <div className="mt-3 flex flex-wrap gap-2">
          {repliesOn && !r.reply && <button type="button" className={sellerPrimaryBtn} onClick={() => { setMode("reply"); setError(null); }}>Reply</button>}
          {!r.reported && <button type="button" className={sellerQuietBtn} onClick={() => { setMode("report"); setError(null); }}>Report this review</button>}
        </div>
      )}
      {mode && (
        <form onSubmit={(e) => { e.preventDefault(); void send(); }} className="mt-3 space-y-3">
          {mode === "report" && (
            <label className="block"><span className={sellerLabel}>What's wrong with it?</span>
              <select className={sellerInput} value={reason} onChange={(e) => setReason(e.target.value as ReviewCode)} disabled={busy}>
                <option value="">Choose a reason</option>
                {REVIEW_CODES.map((c) => <option key={c} value={c}>{CODE_LABEL[c]}</option>)}
              </select>
              <span className={sellerHelp + " block"}>You can report a review that breaks these rules. You can&apos;t hide or delete one. Our team decides, and a review isn&apos;t turned down for being critical.</span>
            </label>
          )}
          <label className="block"><span className={sellerLabel}>{mode === "reply" ? "Your reply" : "Anything we should know? (optional)"}</span>
            <textarea className={sellerInput} rows={4} maxLength={mode === "reply" ? REPLY_MAX : 1000} value={text} onChange={(e) => setText(e.target.value)} disabled={busy} />
            {mode === "reply" && <span className={sellerHelp + " block"}>You get one reply and it can&apos;t be changed. Plain words only, with no links.</span>}
          </label>
          <div className="flex flex-wrap gap-2">
            <button type="submit" className={sellerPrimaryBtn} disabled={busy || (mode === "report" ? reason === "" : text.trim().length < 2)}>{busy ? "Sending..." : mode === "reply" ? "Post reply" : "Send report"}</button>
            <button type="button" className={sellerQuietBtn} onClick={() => setMode(null)} disabled={busy}>Cancel</button>
          </div>
          <div aria-live="polite">{error && <FormMessage ok={false}>{error}</FormMessage>}</div>
        </form>
      )}
    </li>
  );
}

const SellerReviewsPage: NextPageWithLayout<Props> = ({ off, sellerId, isTest, canWrite, repliesOn, rows, page, pages }) => (
  <SellerShell title="Reviews" tab="Reviews" isTest={isTest}>
    {off ? (
      <div className={sellerCard + " mt-5"} data-testid="reviews-not-open">
        <p className="font-bold text-navy">Reviews aren&apos;t open yet</p>
        <p className="mt-1 text-sm text-ink-soft">When they are, what buyers write about your shop will show up here.</p>
      </div>
    ) : (<>
    <p className="mt-2 text-sm text-ink-soft">What buyers wrote about your shop. You can reply once to each review, or report one that breaks the rules. Only our team can hide a review.</p>
    {rows.length === 0 ? (
      <div className={sellerCard + " mt-5"} data-testid="no-shop-reviews">
        <p className="font-bold text-navy">No reviews yet</p>
        <p className="mt-1 text-sm text-ink-soft">When a buyer reviews something you sold, and it's showing, it appears here.</p>
      </div>
    ) : (
      <ul className="mt-5 space-y-4" aria-label="Reviews">{rows.map((r) => <Row key={r.id} r={r} sellerId={sellerId} canWrite={canWrite} repliesOn={repliesOn} />)}</ul>
    )}
    {pages > 1 && (
      <nav aria-label="Pages" className="mt-5 flex items-center gap-3 text-sm">
        {page > 1 && <Link href={sellerUrl("/account/seller/reviews", sellerId, page > 2 ? { page: String(page - 1) } : {})} className="font-semibold text-navy underline underline-offset-2">Newer reviews</Link>}
        <span className="text-ink-soft">Page {page} of {pages}</span>
        {page < pages && <Link href={sellerUrl("/account/seller/reviews", sellerId, { page: String(page + 1) })} className="font-semibold text-navy underline underline-offset-2">Older reviews</Link>}
      </nav>
    )}
    </>)}
  </SellerShell>
);

SellerReviewsPage.getLayout = (p) => <SiteLayout>{p}</SiteLayout>;

export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  const r = await loadSellerPage(ctx);
  if ("stop" in r) return r.stop;
  if ("choose" in r) return CHOOSE_FIRST;
  const { seller } = r;
  const page = pageParam(ctx.query.page);
  const data = await loadShopReviews(seller.id, page);
  if (!data) return { props: { off: true, sellerId: seller.id, isTest: seller.isTest, canWrite: false, repliesOn: false, rows: [], page: 1, pages: 1 } };
  return { props: { off: false, sellerId: seller.id, isTest: seller.isTest, canWrite: r.role === "OWNER" || r.role === "MANAGER", repliesOn: data.policy.sellerReply, rows: data.rows, page, pages: data.pages } };
};

export default SellerReviewsPage;
