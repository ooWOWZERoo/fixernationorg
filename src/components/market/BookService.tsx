// Booking a service from its public page: pick a time, say where, agree to the terms, pay the deposit.
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { apiRequest, DraftBadge, SimulatedBadge } from "@/components/admin/market/ui";
import { cartCard, cartPrimary, taxNoteFor } from "@/components/market/QuoteSummary";
import { FOCUS } from "@/components/market/Storefront";
import type { BookingOffer } from "@/lib/market/booking-offer";
import { bookingDay, bookingTime, cancelText } from "@/lib/market/booking-text";
import { addDays, localDay } from "@/lib/market/slots-core";
import { formatCents } from "@/lib/market/terms-form";
import { US_STATES, US_STATE_NAMES } from "@/lib/us-states";

interface Times {
  timezone: string;
  slots: { startAt: string; endAt: string }[];
}

const WINDOW_DAYS = 30;
const input = "mt-1 block w-full rounded-lg border border-ink-soft/50 bg-white px-3 py-2 text-base text-ink " + FOCUS;
const label = "block text-sm font-bold text-navy";
const EMPTY = { line1: "", line2: "", city: "", state: "", zip: "", county: "" };

export function BookService({ offer: o, action }: { offer: BookingOffer; action: string }) {
  const [open, setOpen] = useState(false);
  if (!open) {
    return <button type="button" onClick={() => setOpen(true)} className={"w-full rounded-lg bg-amber px-5 py-3 text-base font-bold text-navy-dark hover:bg-amber-dark sm:w-auto " + FOCUS} data-testid="book-button">{action}</button>;
  }
  return <BookingForm offer={o} />;
}

function BookingForm({ offer: o }: { offer: BookingOffer }) {
  const [page, setPage] = useState(0);
  const [zone, setZone] = useState<string | null>(null);
  const [times, setTimes] = useState<Times | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [day, setDay] = useState("");
  const [startAt, setStartAt] = useState("");
  const [address, setAddress] = useState(EMPTY);
  const [agreed, setAgreed] = useState(false);
  const [paying, setPaying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (next: number, tz: string | null) => {
    setTimes(null);
    setLoadError(null);
    setStartAt("");
    const from = tz && next > 0 ? addDays(localDay(tz, new Date()), next * WINDOW_DAYS) : null;
    const query = from ? "?from=" + from + "&to=" + addDays(from, WINDOW_DAYS - 1) : "";
    const res = await apiRequest<Times>("/api/market/listings/" + encodeURIComponent(o.listingId) + "/slots" + query);
    if (!res.ok) return setLoadError("We couldn't load the open times. Try again in a minute.");
    setZone(res.data.timezone);
    setTimes(res.data);
    setDay(res.data.slots[0] ? localDay(res.data.timezone, new Date(res.data.slots[0].startAt)) : "");
  }, [o.listingId]);
  // Only when the form opens. Moving between months loads by itself.
  useEffect(() => { void load(0, null); }, [load]);

  const days = useMemo(() => {
    const map = new Map<string, Times["slots"]>();
    for (const s of times?.slots ?? []) {
      const key = localDay(times!.timezone, new Date(s.startAt));
      map.set(key, [...(map.get(key) ?? []), s]);
    }
    return map;
  }, [times]);

  const move = (next: number) => { setPage(next); void load(next, zone); };
  const set = (k: keyof typeof EMPTY) => (e: { target: { value: string } }) => setAddress((a) => ({ ...a, [k]: e.target.value }));

  async function pay(e: FormEvent) {
    e.preventDefault();
    if (!o.terms || !startAt || !agreed || paying) return;
    setPaying(true);
    setError(null);
    const { county, line2, ...rest } = address;
    const res = await apiRequest<{ url: string }>("/api/market/checkout/booking", {
      method: "POST",
      body: {
        listingId: o.listingId, startAt, address: { ...rest, ...(line2.trim() ? { line2 } : {}), ...(o.asksForCounty && county.trim() ? { county } : {}) },
        expectedPriceCents: o.priceCents, expectedDepositCents: o.depositCents, expectedCancelFreeHours: o.cancelFreeHours, termsDocumentId: o.terms.id, termsBodyHash: o.terms.bodyHash, agreed,
      },
    });
    if (res.ok) {
      window.location.assign(res.data.url);
      return; // Stay busy until the browser leaves, so nobody books twice.
    }
    setError(res.error);
    setPaying(false);
    // The time may be gone. Everything else they typed stays.
    if (res.code === "slot_taken" || res.code === "slot_not_open") void load(page, zone);
  }

  return (
    <section aria-labelledby="book-heading" className={cartCard} data-testid="booking-form">
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="book-heading" className="font-display text-2xl text-navy">Pick a time</h2>
        {o.simulated && <SimulatedBadge />}
      </div>
      <p className="mt-1 text-sm text-ink-soft">Times are in {o.zone}, where the seller is.</p>

      <div aria-live="polite" aria-busy={!times && !loadError}>
        {loadError && (
          <p className="mt-3 font-semibold text-red-700">{loadError} <button type="button" onClick={() => void load(page, zone)} className={"underline underline-offset-2 " + FOCUS}>Try again</button></p>
        )}
        {!times && !loadError && <p className="mt-3 text-ink-soft">Loading open times...</p>}
        {times && days.size === 0 && <p className="mt-3 text-ink">Nothing is open in these {WINDOW_DAYS} days.</p>}
        {times && days.size > 0 && (
          <div className="mt-3">
            <label htmlFor="book-day" className={label}>Day</label>
            <select id="book-day" value={day} disabled={paying} onChange={(e) => { setDay(e.target.value); setStartAt(""); }} className={input}>
              {[...days].map(([key, slots]) => <option key={key} value={key}>{bookingDay(slots[0].startAt, times.timezone)}</option>)}
            </select>
            <fieldset className="mt-3" disabled={paying}>
              <legend className={label}>Start time</legend>
              <div className="mt-2 flex flex-wrap gap-2">
                {(days.get(day) ?? []).map((s) => (
                  <label key={s.startAt} className={"cursor-pointer rounded-lg border px-3 py-2 text-sm font-semibold tabular-nums focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-navy " + (startAt === s.startAt ? "border-navy bg-navy text-white" : "border-ink-soft/50 bg-white text-navy")}>
                    <input type="radio" name="book-time" value={s.startAt} checked={startAt === s.startAt} onChange={() => setStartAt(s.startAt)} className="sr-only" />
                    {bookingTime(s.startAt, times.timezone)}
                  </label>
                ))}
              </div>
            </fieldset>
          </div>
        )}
      </div>
      <div className="mt-3 flex gap-4 text-sm font-bold text-navy">
        {page > 0 && <button type="button" onClick={() => move(page - 1)} disabled={paying} className={"underline underline-offset-2 " + FOCUS}>Earlier dates</button>}
        {times && page < 11 && <button type="button" onClick={() => move(page + 1)} disabled={paying} className={"underline underline-offset-2 " + FOCUS}>Later dates</button>}
      </div>

      {!o.signedIn ? (
        <p className="mt-5 text-ink">
          <Link href={"/signin?callbackUrl=" + encodeURIComponent("/market/l/" + o.slug)} className={"font-bold text-navy underline underline-offset-2 " + FOCUS}>Sign in to book</Link>. You need an account so you can see your booking later.
        </p>
      ) : (
        <form onSubmit={pay} className="mt-6 space-y-6">
          <fieldset disabled={paying}>
            <legend className="font-display text-2xl text-navy">Where should they come?</legend>
            <p className="mt-1 text-sm text-ink-soft">The seller sees this address once you&apos;ve paid. We check that they work there.</p>
            <div className="mt-3 grid gap-3 sm:grid-cols-6">
              <div className="sm:col-span-6"><label htmlFor="book-line1" className={label}>Street address</label><input id="book-line1" required maxLength={200} autoComplete="address-line1" value={address.line1} onChange={set("line1")} className={input} /></div>
              <div className="sm:col-span-6"><label htmlFor="book-line2" className={label}>Apartment or unit (optional)</label><input id="book-line2" maxLength={200} autoComplete="address-line2" value={address.line2} onChange={set("line2")} className={input} /></div>
              <div className="sm:col-span-3"><label htmlFor="book-city" className={label}>City</label><input id="book-city" required maxLength={200} autoComplete="address-level2" value={address.city} onChange={set("city")} className={input} /></div>
              <div className="sm:col-span-2">
                <label htmlFor="book-state" className={label}>State</label>
                <select id="book-state" required autoComplete="address-level1" value={address.state} onChange={set("state")} className={input}>
                  <option value="">Pick one</option>
                  {US_STATES.map((s) => <option key={s} value={s}>{US_STATE_NAMES[s] ?? s}</option>)}
                </select>
              </div>
              <div className="sm:col-span-1"><label htmlFor="book-zip" className={label}>ZIP</label><input id="book-zip" required inputMode="numeric" maxLength={10} autoComplete="postal-code" value={address.zip} onChange={set("zip")} className={input} /></div>
              {o.asksForCounty && <div className="sm:col-span-6"><label htmlFor="book-county" className={label}>County</label><input id="book-county" required maxLength={200} value={address.county} onChange={set("county")} className={input} /></div>}
            </div>
          </fieldset>

          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-display text-2xl text-navy">{o.terms?.title ?? "Buyer terms"}</h3>
              {o.terms?.draft && <DraftBadge />}
            </div>
            {o.terms ? (
              <>
                <div tabIndex={0} role="region" aria-label="Buyer terms text" className={"mt-3 max-h-60 overflow-y-auto whitespace-pre-wrap break-words rounded-xl border border-navy/10 p-4 text-sm leading-relaxed text-ink " + FOCUS}>{o.terms.body}</div>
                <label className="mt-4 flex items-start gap-3 text-ink">
                  <input type="checkbox" required checked={agreed} disabled={paying} onChange={(e) => setAgreed(e.target.checked)} className="mt-1 h-4 w-4" />
                  <span>I&apos;ve read version {o.terms.version} of the buyer terms and I agree to them.</span>
                </label>
                <p className="mt-2 text-xs text-ink-soft">We save the version you agreed to with your order, plus the time, your IP address and your browser type.</p>
              </>
            ) : (
              <p className="mt-3 text-ink">You can&apos;t book yet because the buyer terms aren&apos;t ready.</p>
            )}
          </div>

          <BookingSummary offer={o} startAt={startAt} />
          <p className="text-sm text-ink-soft">{taxNoteFor(o.automaticTax)}</p>
          <div>
            {error && <p role="alert" className="mb-4 rounded-lg bg-red-50 p-3 text-red-800">{error}</p>}
            <button type="submit" disabled={!o.terms || !startAt || !agreed || paying} aria-describedby="book-note" className={cartPrimary}>{paying ? "Opening the payment page..." : "Continue to payment"}</button>
            <p id="book-note" className="mt-3 text-sm text-ink-soft">
              {!startAt ? "Pick a time first. " : o.terms && !agreed ? "Tick the box under the buyer terms first. " : ""}
              {o.simulated ? "This is a test site, so no card is charged." : "You pay by card on Stripe. We don't see your card number."} We hold your time while you pay.
            </p>
          </div>
        </form>
      )}
    </section>
  );
}

/** What they're about to pay, for when, and until when they can change their mind. */
export function BookingSummary({ offer: o, startAt }: { offer: BookingOffer; startAt: string }) {
  const balance = o.priceCents - o.depositCents;
  const picked = startAt ? bookingDay(startAt, o.timezone) + " at " + bookingTime(startAt, o.timezone) : null;
  const cancel = startAt ? cancelText({ startAt, timezone: o.timezone, cancelFreeHours: o.cancelFreeHours }, new Date()) : null;
  return (
    <dl className="border-t border-navy/10 pt-4 text-ink">
      {picked && <div className="flex justify-between gap-4 py-1"><dt>When</dt><dd className="text-right font-semibold">{picked}</dd></div>}
      {cancel && <div className="flex flex-col gap-1 py-1 sm:flex-row sm:justify-between sm:gap-4"><dt className="shrink-0">Canceling</dt><dd className="text-sm sm:max-w-md sm:text-right" data-testid="booking-cancel-text">{cancel}</dd></div>}
      <div className="flex justify-between gap-4 py-1"><dt>Price</dt><dd className="tabular-nums">{formatCents(o.priceCents)}</dd></div>
      {balance > 0 && <div className="flex justify-between gap-4 py-1"><dt>Due after the work is done</dt><dd className="tabular-nums">{formatCents(balance)}</dd></div>}
      <div className="flex items-baseline justify-between gap-4 py-1 text-navy"><dt className="font-bold">{balance > 0 ? "Deposit to pay now" : "To pay now"}</dt><dd className="font-display text-3xl tabular-nums">{formatCents(o.depositCents)}</dd></div>
    </dl>
  );
}
