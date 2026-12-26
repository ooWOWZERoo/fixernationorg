import Link from "next/link";
import { SimulatedBadge } from "@/components/admin/market/ui";
import type { SellerCard } from "@/lib/market/scorecard";
import type { Audience, MedianNumber, MetricKey, RateNumber, RatingFact, Records } from "@/lib/market/scorecard-core";
import {
  METRIC_TEXT, NOT_ENOUGH, durationText, RATING_NOT_AVAILABLE, SCORECARDS_OFF, SELLER_SCORECARD_OFF, SIMULATED_ONLY, medianText, notEnoughDetail, percentText, periodText, rateText, ratingCountText, ratingText, recordHref, recordLabel, targetText,
} from "@/lib/market/scorecard-text";

const box = "rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-700 dark:bg-slate-800";
const muted = "text-sm text-slate-600 dark:text-slate-300";

function RecordLinks({ records, audience, sellerId }: { records: Records; audience: Audience; sellerId: string }) {
  if (records.items.length === 0) return null;
  return (
    <details className="mt-3 text-sm">
      <summary className="cursor-pointer font-semibold text-navy dark:text-sky-200">See the records behind this</summary>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
        {records.items.map((r) => (
          <li key={r.kind + r.id}><Link href={recordHref(r, audience, sellerId)} className="text-navy underline underline-offset-2 dark:text-sky-200">{recordLabel(r)}</Link></li>
        ))}
      </ul>
      {records.more > 0 && <p className={`mt-2 ${muted}`}>and {records.more} more</p>}
    </details>
  );
}

function Tile({ k, label, headline, line, help, extra, children }: { k: string; label: string; headline: string; line: string; help: string; extra?: string | null; children?: React.ReactNode }) {
  return (
    <li className={box} data-testid={"metric-" + k}>
      <h3 className="text-sm font-bold text-slate-700 dark:text-slate-100">{label}</h3>
      <p className="mt-1 text-2xl font-bold tabular-nums text-slate-900 dark:text-white">{headline}</p>
      <p className={`mt-1 ${muted}`}>{line}</p>
      {extra && <p className="mt-1 text-sm font-semibold text-slate-700 dark:text-slate-200">{extra}</p>}
      <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">{help}</p>
      {children}
    </li>
  );
}

/**
 * One seller's scorecard. Under the minimum number of orders the page holds no numbers at all, so there is nothing to
 * show but the message. Every number says what it was counted out of, and links to the records behind it.
 */
export function ScorecardView({ data, audience }: { data: SellerCard; audience: Audience }) {
  if (data.state === "off") return <p className={box} data-testid="scorecard-off">{audience === "admin" ? SCORECARDS_OFF : SELLER_SCORECARD_OFF}</p>;
  const card = data.card;
  if (!card) return <p className={box} data-testid="scorecard-none">No scorecard yet. They are worked out each night, so check back tomorrow.</p>;
  const period = periodText(card.periodStart, card.periodEnd, data.timezone);
  return (
    <section aria-label="Scorecard">
      <p className={`flex flex-wrap items-center gap-2 ${muted}`}>
        <span data-testid="period">{period}</span>
        <span>{card.ordersCounted} {card.ordersCounted === 1 ? "order" : "orders"} counted</span>
        {card.simulatedOnly && <SimulatedBadge />}
      </p>
      {card.simulatedOnly && <p className={`mt-1 ${muted}`}>{SIMULATED_ONLY}</p>}
      {!card.enough ? (
        <div className={`${box} mt-4`} data-testid="not-enough">
          <p className="font-bold text-slate-800 dark:text-slate-100">{NOT_ENOUGH}</p>
          <p className={`mt-1 ${muted}`}>{notEnoughDetail(card.ordersCounted, card.minOrders)}</p>
        </div>
      ) : (
        <ul className="mt-4 grid gap-4 sm:grid-cols-2" aria-label="Scores">
          {(Object.keys(card.metrics) as MetricKey[]).map((key) => {
            const m = card.metrics[key];
            const t = METRIC_TEXT[key];
            if (!m) return null;
            if (key === "RATING") {
              const r = m as RatingFact;
              if (!r.available) return <Tile key={key} k={key} label={t.label} headline="Not available yet" line={RATING_NOT_AVAILABLE} help={t.help} />;
              return (
                <Tile key={key} k={key} label={t.label} headline={r.averageHundredths === null ? "None yet" : ratingText(r.averageHundredths)} line={ratingCountText(r.count) + ", " + period} help={t.help}>
                  {audience === "seller" && r.count > 0 && (
                    <Link href={"/account/seller/reviews?sellerId=" + encodeURIComponent(data.sellerId)} className="mt-3 inline-block text-sm font-semibold text-navy underline underline-offset-2 dark:text-sky-200">See your reviews</Link>
                  )}
                </Tile>
              );
            }
            if (key === "RESPONSE_TIME") {
              const med = m as MedianNumber;
              return (
                <Tile key={key} k={key} label={t.label} headline={med.medianMinutes === null ? "None yet" : durationText(med.medianMinutes)} line={medianText(med) + ", " + period} help={t.help}>
                  <RecordLinks records={med.records} audience={audience} sellerId={data.sellerId} />
                </Tile>
              );
            }
            const rate = m as RateNumber;
            return (
              <Tile
                key={key} k={key} label={t.label} headline={rate.bps === null ? "None yet" : percentText(rate.bps)} line={rateText(rate, t.unit) + ", " + period} help={t.help}
                extra={key === "DEFECT_RATE" ? targetText(rate.bps, card.defectTargetBps) : null}
              >
                <RecordLinks records={rate.records} audience={audience} sellerId={data.sellerId} />
              </Tile>
            );
          })}
        </ul>
      )}
    </section>
  );
}
