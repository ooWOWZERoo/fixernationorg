// The pieces both sides of a case share, and the forms each side acts with.
import { useRouter } from "next/router";
import { useState } from "react";
import { ConfirmDialog, SimulatedBadge, When, apiRequest, fmtCents } from "@/components/admin/market/ui";
import { FormMessage, StatusChip } from "@/components/dashboard/parts";
import { sellerCard, sellerHelp, sellerInput, sellerLabel, sellerPrimaryBtn, sellerQuietBtn } from "@/components/market/seller-ui";
import type { SellerAction } from "@/lib/market/case-core";
import { KIND_TEXT, NOT_PAID_YET, RETURN_SHIPPING_TEXT, caseStatusText, decidedText, proposalText } from "@/lib/market/case-text";
import type { CaseView } from "@/lib/market/case-views";
import { CARRIERS, checkShipment } from "@/lib/market/fulfilment-core";
import { formatBps, parseDollarsToCents } from "@/lib/market/terms-form";

type Side = "BUYER" | "SELLER";

/** Sends one change and reloads the page, so what's shown comes from the server. */
function useCaseCall() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run(url: string, body: unknown): Promise<boolean> {
    setBusy(true);
    setError(null);
    const res = await apiRequest(url, { method: "POST", body });
    if (res.ok) await router.replace(router.asPath, undefined, { scroll: false });
    else setError(res.error);
    setBusy(false);
    return res.ok;
  }
  return { busy, error, setError, run };
}

const api = (id: string, path: string) => "/api/market/cases/" + encodeURIComponent(id) + path;
const respondUrl = (id: string) => "/api/market/seller/cases/" + encodeURIComponent(id) + "/respond";

export function CaseSummary({ c, side }: { c: CaseView; side: Side }) {
  const status = caseStatusText(side, c.status);
  return (
    <section className={sellerCard + " mt-4"} aria-labelledby="case-title" data-testid="case-summary">
      <p className="flex flex-wrap items-center gap-2">
        <span data-testid="case-status"><StatusChip tone={status.tone}>{status.text}</StatusChip></span>
        {c.simulated && <SimulatedBadge />}
      </p>
      <h2 id="case-title" className="mt-2 font-display text-2xl font-normal text-navy">{c.quantity} x {c.title}</h2>
      <p className="mt-1 text-sm text-ink-soft">{side === "BUYER" ? "Sold by " + c.shop : "Bought by " + c.buyerName}. Opened <When value={c.createdAt} time />.</p>
      <dl className="mt-4 grid gap-4 text-ink sm:grid-cols-2">
        <div><dt className="text-sm text-ink-soft">What&apos;s wrong</dt><dd className="font-semibold">{KIND_TEXT[c.kind].label}</dd></div>
        <div><dt className="text-sm text-ink-soft">{side === "BUYER" ? "You asked for" : "The buyer asked for"}</dt><dd className="font-semibold tabular-nums">{fmtCents(c.requestedCents)} before tax</dd></div>
        {c.sellerDueAt && <div data-testid="case-due"><dt className="text-sm text-ink-soft">{side === "BUYER" ? "The seller has until" : "Answer by"}</dt><dd className="font-semibold"><When value={c.sellerDueAt} time /></dd></div>}
        {c.returnTracking && <div><dt className="text-sm text-ink-soft">Return tracking</dt><dd className="break-all font-semibold">{c.returnCarrier} {c.returnTracking}</dd></div>}
      </dl>
      <h3 className="mt-5 text-sm font-bold text-navy">{side === "BUYER" ? "What you told us" : "What the buyer says"}</h3>
      <p className="mt-1 whitespace-pre-wrap break-words text-ink">{c.buyerStatement}</p>
      {c.resolution && (
        <div className="mt-5 rounded-xl border border-navy/10 bg-cream-panel px-4 py-3 text-ink" data-testid="case-resolution">
          <p className="font-semibold">{decidedText(c.resolution.outcome, c.resolution.cents)}</p>
          <p className="mt-1 whitespace-pre-wrap break-words">{c.resolution.reason}</p>
          {c.resolution.at && <p className="mt-1 text-sm text-ink-soft">Decided <When value={c.resolution.at} time />.</p>}
        </div>
      )}
      {c.proposedOutcome && (
        <div className="mt-5 rounded-xl border border-navy/10 bg-cream-panel px-4 py-3 text-ink" data-testid="case-proposal">
          <p className="font-semibold">{proposalText(c.proposedOutcome, c.proposedCents)}</p>
          {(c.proposedOutcome === "REFUND_FULL" || c.proposedOutcome === "REFUND_PARTIAL") && !c.resolution && <p className="mt-1 text-sm text-ink-soft">{NOT_PAID_YET}</p>}
        </div>
      )}
      {c.returns && (
        <p className="mt-4 text-sm text-ink-soft">
          {RETURN_SHIPPING_TEXT[c.returns.shippingPayer]}{c.returns.restockingFeeBps > 0 && " A restocking fee of " + formatBps(c.returns.restockingFeeBps) + " can come off the refund."}
        </p>
      )}
    </section>
  );
}

export function CaseMessages({ c, side }: { c: CaseView; side: Side }) {
  const { busy, error, run } = useCaseCall();
  const [text, setText] = useState("");
  const author = (role: CaseView["messages"][number]["role"]) => (role === side ? "You" : role === "BUYER" ? c.buyerName : role === "SELLER" ? c.shop : "Fixer Nation");
  return (
    <section className={sellerCard} aria-labelledby="case-messages" data-testid="case-messages">
      <h2 id="case-messages" className="font-bold text-navy">Messages</h2>
      <ol className="mt-3 space-y-4">
        {c.messages.map((m) => m.role === "SYSTEM" ? (
          <li key={m.id} className="text-sm text-ink-soft">{m.body} <When value={m.createdAt} time /></li>
        ) : (
          <li key={m.id} className={"rounded-xl border border-navy/10 px-4 py-3 " + (m.role === side ? "bg-cream-panel" : "bg-white")}>
            <p className="text-sm text-ink-soft"><span className="font-bold text-navy">{author(m.role)}</span> <When value={m.createdAt} time /></p>
            <p className="mt-1 whitespace-pre-wrap break-words text-ink">{m.body}</p>
          </li>
        ))}
      </ol>
      {c.canMessage ? (
        <form className="mt-5" onSubmit={async (e) => { e.preventDefault(); if (await run(api(c.id, "/messages"), { body: text })) setText(""); }}>
          <label className="block">
            <span className={sellerLabel}>Write a message</span>
            <textarea className={sellerInput} rows={4} maxLength={4000} value={text} onChange={(e) => setText(e.target.value)} disabled={busy} />
          </label>
          <p className={sellerHelp}>{side === "BUYER" ? "The seller and our team can read this." : "The buyer and our team can read this."} You can&apos;t edit or delete a message once it&apos;s sent.</p>
          <button type="submit" className={sellerPrimaryBtn + " mt-3"} disabled={busy || text.trim() === ""}>{busy ? "Sending..." : "Send message"}</button>
          <div aria-live="polite">{error && <FormMessage ok={false}>{error}</FormMessage>}</div>
        </form>
      ) : <p className="mt-4 text-sm text-ink-soft">This case is closed to new messages.</p>}
    </section>
  );
}

export function BuyerCaseActions({ c }: { c: CaseView }) {
  const { busy, error, setError, run } = useCaseCall();
  const [asking, setAsking] = useState<"ESCALATE" | "WITHDRAW" | null>(null);
  const [carrier, setCarrier] = useState("USPS");
  const [other, setOther] = useState("");
  const [tracking, setTracking] = useState("");
  const can = (a: string) => (c.actions as string[]).includes(a);
  const url = api(c.id, "/actions");

  async function sendBack(e: React.FormEvent) {
    e.preventDefault();
    const shipment = { carrier, otherCarrier: carrier === "Other" ? other : null, trackingNumber: tracking };
    const check = checkShipment(shipment);
    if (!check.ok) return setError(check.error);
    await run(url, { action: "RETURN_SENT", shipment });
  }

  if (c.actions.length === 0) return null;
  return (
    <section className={sellerCard} aria-labelledby="case-next" data-testid="case-actions">
      <h2 id="case-next" className="font-bold text-navy">What you can do</h2>
      {can("RETURN_SENT") && (
        <form onSubmit={sendBack} className="mt-3 space-y-3">
          <p className="text-sm text-ink-soft">The seller wrote down how to send it back. Add the tracking number once it&apos;s on its way.</p>
          <label className="block"><span className={sellerLabel}>Carrier</span>
            <select className={sellerInput} value={carrier} onChange={(e) => setCarrier(e.target.value)} disabled={busy}>{CARRIERS.map((x) => <option key={x}>{x}</option>)}</select>
          </label>
          {carrier === "Other" && <label className="block"><span className={sellerLabel}>Carrier&apos;s name</span><input className={sellerInput} value={other} maxLength={40} onChange={(e) => setOther(e.target.value)} disabled={busy} /></label>}
          <label className="block"><span className={sellerLabel}>Tracking number</span><input className={sellerInput} value={tracking} maxLength={60} onChange={(e) => setTracking(e.target.value)} disabled={busy} /></label>
          <button type="submit" className={sellerPrimaryBtn} disabled={busy}>{busy ? "Saving..." : "I've sent it back"}</button>
        </form>
      )}
      <div className="mt-4 flex flex-wrap gap-2">
        {can("ESCALATE") && <button type="button" className={sellerQuietBtn} disabled={busy} onClick={() => { setError(null); setAsking("ESCALATE"); }}>Ask our team to step in</button>}
        {can("WITHDRAW") && <button type="button" className={sellerQuietBtn} disabled={busy} onClick={() => { setError(null); setAsking("WITHDRAW"); }}>Withdraw this case</button>}
      </div>
      <div aria-live="polite">{error && !asking && <FormMessage ok={false}>{error}</FormMessage>}</div>
      <ConfirmDialog
        open={asking !== null} title={asking === "WITHDRAW" ? "Withdraw this case?" : "Ask our team to step in?"} confirmLabel={asking === "WITHDRAW" ? "Withdraw it" : "Ask our team"}
        tone={asking === "WITHDRAW" ? "danger" : "primary"} busy={busy} error={error} onCancel={() => setAsking(null)}
        onConfirm={async () => { if (asking && (await run(url, { action: asking }))) setAsking(null); }}
      >
        {asking === "WITHDRAW"
          ? <p>Do this if it&apos;s been sorted out. You can&apos;t reopen this case. You can open a new one for the same item if there&apos;s still time.</p>
          : <p>We&apos;ll read what you and the seller wrote and decide what happens next. You can both still add messages.</p>}
      </ConfirmDialog>
    </section>
  );
}

const ANSWERS: { action: SellerAction; label: string; help: string; note: string | null; noteNeeded: boolean }[] = [
  { action: "ACCEPT_REFUND", label: "Agree to the refund", help: "You agree the buyer should get what they asked for. Our team handles the refund, so it doesn't go out right away.", note: "Anything to add? (optional)", noteNeeded: false },
  { action: "OFFER_PARTIAL", label: "Offer part of it", help: "Suggest a smaller refund. The buyer can ask our team to step in if they don't agree.", note: "Why this amount? (optional)", noteNeeded: false },
  { action: "OFFER_REPLACEMENT", label: "Offer to put it right", help: "Send another one, or do the work again.", note: "What will you do, and when? (optional)", noteNeeded: false },
  { action: "APPROVE_RETURN", label: "Take it back", help: "The buyer sends it back and adds a tracking number.", note: "Where and how should they send it?", noteNeeded: true },
  { action: "DECLINE", label: "Say no", help: "The buyer can ask our team to step in.", note: "Why not?", noteNeeded: true },
];

export function SellerCaseActions({ c }: { c: CaseView }) {
  const { busy, error, setError, run } = useCaseCall();
  const [action, setAction] = useState<SellerAction | null>(null);
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const can = (a: string) => (c.actions as string[]).includes(a);
  const options = ANSWERS.filter((o) => can(o.action));
  const chosen = options.find((o) => o.action === action) ?? null;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!chosen) return setError("Choose an answer first.");
    const cents = chosen.action === "OFFER_PARTIAL" ? parseDollarsToCents(amount) : undefined;
    if (cents === null || cents === 0) return setError("Enter an amount, like 12.50.");
    if (chosen.noteNeeded && note.trim().length < 5) return setError("Fill in the box below your answer. The buyer needs to know.");
    await run(respondUrl(c.id), { action: chosen.action, ...(cents ? { cents } : {}), ...(note.trim() ? { note } : {}) });
  }

  if (!c.canAnswer) {
    return c.canMessage && c.status === "OPEN" ? <section className={sellerCard}><p className="text-sm text-ink">An owner or manager of this shop has to answer this case. You can still write to the buyer.</p></section> : null;
  }
  if (can("RETURN_RECEIVED")) {
    return (
      <section className={sellerCard} aria-labelledby="case-return" data-testid="case-actions">
        <h2 id="case-return" className="font-bold text-navy">Has it come back?</h2>
        <p className="mt-2 text-sm text-ink-soft">Press this once you have the item in hand. If something isn&apos;t right with it, write that in a message.</p>
        <button type="button" className={sellerPrimaryBtn + " mt-3"} disabled={busy} onClick={() => run(respondUrl(c.id), { action: "RETURN_RECEIVED" })}>{busy ? "Saving..." : "I have it back"}</button>
        <div aria-live="polite">{error && <FormMessage ok={false}>{error}</FormMessage>}</div>
      </section>
    );
  }
  if (options.length === 0) return null;
  return (
    <section className={sellerCard} aria-labelledby="case-answer" data-testid="case-actions">
      <h2 id="case-answer" className="font-bold text-navy">Your answer</h2>
      <p className="mt-1 text-sm text-ink-soft">You can answer once. After that, use messages.</p>
      <form onSubmit={submit} className="mt-4">
        <fieldset className="space-y-3" disabled={busy}>
          <legend className="sr-only">Choose an answer</legend>
          {options.map((o) => (
            <label key={o.action} className={"flex cursor-pointer gap-3 rounded-xl border p-3 " + (action === o.action ? "border-navy bg-cream-panel" : "border-navy/10")}>
              <input type="radio" name="answer" className="mt-1" checked={action === o.action} onChange={() => { setAction(o.action); setError(null); }} />
              <span><span className="block font-semibold text-navy">{o.label}</span><span className="block text-sm text-ink-soft">{o.help}</span></span>
            </label>
          ))}
          {action === "OFFER_PARTIAL" && (
            <label className="block"><span className={sellerLabel}>Refund, before tax ($)</span>
              <input className={sellerInput} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
              <span className={sellerHelp + " block"}>Less than the {fmtCents(c.requestedCents)} the buyer asked for.</span>
            </label>
          )}
          {chosen?.note && <label className="block"><span className={sellerLabel}>{chosen.note}</span><textarea className={sellerInput} rows={3} maxLength={4000} value={note} onChange={(e) => setNote(e.target.value)} /><span className={sellerHelp + " block"}>The buyer can read this.</span></label>}
        </fieldset>
        <button type="submit" className={sellerPrimaryBtn + " mt-4"} disabled={busy || !chosen}>{busy ? "Sending..." : "Send answer"}</button>
        <div aria-live="polite">{error && <FormMessage ok={false}>{error}</FormMessage>}</div>
      </form>
    </section>
  );
}
