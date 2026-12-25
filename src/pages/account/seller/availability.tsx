import Link from "next/link";
import { useRouter } from "next/router";
import { useState } from "react";
import type { GetServerSideProps } from "next";
import { apiRequest } from "@/components/admin/market/ui";
import { FormMessage, RingHeroCard, StatusChip } from "@/components/dashboard/parts";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { DateForm, HoursForm, WEEK_ORDER, type SavedRule } from "@/components/market/AvailabilityForms";
import { SellerShell, sellerCard, sellerQuietBtn, sellerUrl } from "@/components/market/seller-ui";
import { db } from "@/lib/db";
import { loadAvailability, type ExceptionView } from "@/lib/market/availability";
import { DAY_NAMES, dateText, hoursText, servicesTooLong, weekSummary } from "@/lib/market/availability-core";
import { loadListingsPage } from "@/lib/market/seller-listing-page";
import { localDay, zoneLabel } from "@/lib/market/slots-core";
import { durationText } from "@/lib/market/storefront-core";
import type { NextPageWithLayout } from "@/types/next";

interface Props {
  sellerId: string;
  isTest: boolean;
  canEdit: boolean;
  /** "Pacific Time (America/Los_Angeles)". Worked out on the server so it never differs in the browser. */
  zone: string;
  today: string;
  rules: SavedRule[];
  exceptions: ExceptionView[];
  tooLong: { title: string; durationMinutes: number }[];
}

const API = "/api/market/seller/availability";

const AvailabilityPage: NextPageWithLayout<Props> = ({ sellerId, isTest, canEdit, zone, today, rules, exceptions, tooLong }) => {
  const router = useRouter();
  const [editing, setEditing] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const refresh = async () => { setEditing(null); setConfirm(null); await router.replace(router.asPath, undefined, { scroll: false }); };

  async function send(path: string, method: "PATCH" | "DELETE", body?: Omit<SavedRule, "id">) {
    setError(null);
    setBusy(true);
    const res = await apiRequest(sellerUrl(API + path, sellerId), body ? { method, body } : { method });
    setBusy(false);
    setConfirm(null);
    if (res.ok) await refresh();
    else setError(res.error);
  }

  /** Delete, with a second press that names what goes. */
  const remove = (id: string, path: string, what: string, label: string) =>
    confirm === id ? (
      <span className="flex flex-wrap items-center gap-2" role="group" aria-label={"Confirm: " + label + " " + what}>
        <span className="text-sm font-semibold text-ink">{label} {what}?</span>
        <button type="button" disabled={busy} onClick={() => send(path, "DELETE")} className="rounded-lg bg-red-700 px-4 py-2 text-sm font-bold text-white hover:bg-red-800 disabled:opacity-60">Yes</button>
        <button type="button" onClick={() => setConfirm(null)} className={sellerQuietBtn}>No, keep it</button>
      </span>
    ) : (
      <button type="button" onClick={() => setConfirm(id)} aria-label={label + " " + what} className={sellerQuietBtn}>{label}</button>
    );

  const week = weekSummary(rules);
  return (
    <SellerShell title="Availability" tab="Availability" isTest={isTest}>
      <div className="mx-auto mt-6 max-w-3xl space-y-6">
        <Link href={sellerUrl("/account/seller/listings", sellerId)} className="text-sm font-semibold text-navy underline">Back to your listings</Link>
        <RingHeroCard
          eyebrow="Your normal week"
          title={week.days === 0 ? "No hours set yet" : "Open " + week.days + (week.days === 1 ? " day" : " days") + " a week"}
          line={week.days === 0 ? "Buyers can't pick a time for your services until you add some hours." : "That's " + durationText(week.minutes) + " a week when buyers can book you. You'll have one booking at a time."}
          ring={{ value: week.days, total: 7, label: "days open" }}
        />
        <p className="text-sm text-ink-soft" data-testid="seller-zone">All times are in <strong className="text-ink">{zone}</strong>. If that&apos;s the wrong time zone, contact us and we&apos;ll change it.</p>
        {!canEdit && <p className="text-sm text-ink-soft">You can look at these hours. The owner or a manager can change them.</p>}
        {tooLong.map((s, i) => (
          <div key={i} className={`${sellerCard} flex flex-wrap items-center gap-3`} data-testid="too-long">
            <StatusChip tone="watch">Can&apos;t be booked</StatusChip>
            <p className="text-sm text-ink">{s.title} takes {durationText(s.durationMinutes)}, which is longer than any of your weekly hours.</p>
          </div>
        ))}
        {error && <FormMessage ok={false}>{error}</FormMessage>}

        <section className={sellerCard} aria-labelledby="weekly">
          <h2 id="weekly" className="font-display text-xl font-normal text-navy">Weekly hours</h2>
          <p className="mt-1 text-sm text-ink-soft">These repeat every week. Changing them doesn&apos;t move or cancel anything already booked.</p>
          <ul className="mt-4 divide-y divide-navy/10">
            {WEEK_ORDER.map((d) => {
              const own = rules.filter((r) => r.weekday === d);
              return (
                <li key={d} className="py-4" data-testid={"day-" + d}>
                  <h3 className="font-bold text-navy">{DAY_NAMES[d]}</h3>
                  {own.length === 0 && <p className="mt-1 text-sm text-ink-soft">Closed</p>}
                  {own.map((r) => {
                    const hours = hoursText(r.startMinute, r.endMinute);
                    const what = DAY_NAMES[d] + ", " + hours;
                    if (editing === r.id) return <div key={r.id} className="mt-3"><HoursForm sellerId={sellerId} zone={zone} rule={r} onDone={refresh} onCancel={() => setEditing(null)} /></div>;
                    return (
                      <div key={r.id} className="mt-2 flex flex-wrap items-center justify-between gap-3">
                        <p className="flex flex-wrap items-center gap-2 text-sm text-ink">{hours}{!r.active && <StatusChip tone="neutral">Turned off</StatusChip>}</p>
                        {canEdit && (
                          <div className="flex flex-wrap gap-2">
                            <button type="button" onClick={() => setEditing(r.id)} aria-label={"Edit " + what} className={sellerQuietBtn}>Edit</button>
                            <button type="button" disabled={busy} aria-label={(r.active ? "Turn off " : "Turn on ") + what} className={sellerQuietBtn}
                              onClick={() => send("/rules/" + encodeURIComponent(r.id), "PATCH", { weekday: r.weekday, startMinute: r.startMinute, endMinute: r.endMinute, active: !r.active })}>{r.active ? "Turn off" : "Turn on"}</button>
                            {remove(r.id, "/rules/" + encodeURIComponent(r.id), what, "Delete")}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </li>
              );
            })}
          </ul>
          {canEdit && (
            <div className="mt-4 border-t border-navy/10 pt-5">
              <h3 className="mb-3 font-bold text-navy">Add hours</h3>
              <HoursForm sellerId={sellerId} zone={zone} onDone={refresh} />
              <p className="mt-3 text-xs text-ink-soft">Taking a lunch break? Add the morning and the afternoon separately.</p>
            </div>
          )}
        </section>

        <section className={sellerCard} aria-labelledby="dates">
          <h2 id="dates" className="font-display text-xl font-normal text-navy">Days off and special hours</h2>
          <p className="mt-1 text-sm text-ink-soft">For one date, these replace your weekly hours. Anything already booked that day stays booked.</p>
          {exceptions.length === 0 ? (
            <p className="mt-4 text-sm text-ink">No upcoming changes. Every week follows your weekly hours.</p>
          ) : (
            <ul className="mt-4 divide-y divide-navy/10">
              {exceptions.map((e) => (
                <li key={e.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <p className="text-sm text-ink"><span className="font-bold text-navy">{dateText(e.date)}</span><br />{e.closed || e.startMinute === null || e.endMinute === null ? "Closed all day" : "Open " + hoursText(e.startMinute, e.endMinute)}</p>
                  {canEdit && remove(e.id, "/exceptions/" + encodeURIComponent(e.id), "the change on " + dateText(e.date), "Remove")}
                </li>
              ))}
            </ul>
          )}
          {canEdit && (
            <div className="mt-4 border-t border-navy/10 pt-5">
              <h3 className="mb-3 font-bold text-navy">Change one day</h3>
              <DateForm sellerId={sellerId} zone={zone} today={today} onDone={refresh} />
            </div>
          )}
        </section>
      </div>
    </SellerShell>
  );
};

AvailabilityPage.getLayout = (page) => <SiteLayout>{page}</SiteLayout>;

export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  const r = await loadListingsPage(ctx);
  if ("stop" in r) return r.stop;
  const { seller } = r;
  const now = new Date();
  const [{ rules, exceptions }, services] = await Promise.all([
    loadAvailability(seller, now),
    db.marketListing.findMany({ where: { sellerId: seller.id, type: "SERVICE", status: "APPROVED" }, orderBy: { title: "asc" }, take: 100, select: { title: true, serviceDetail: { select: { durationMinutes: true } } } }),
  ]);
  const timed = services.flatMap((s) => (s.serviceDetail ? [{ title: s.title, durationMinutes: s.serviceDetail.durationMinutes }] : []));
  return {
    props: {
      sellerId: seller.id, isTest: seller.isTest, canEdit: r.canEdit, zone: zoneLabel(seller.timezone) + " (" + seller.timezone + ")", today: localDay(seller.timezone, now),
      rules, exceptions, tooLong: servicesTooLong(rules, timed),
    },
  };
};

export default AvailabilityPage;
