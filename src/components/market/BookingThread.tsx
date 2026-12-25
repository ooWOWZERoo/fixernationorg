import { useState } from "react";
import { apiRequest, When } from "@/components/admin/market/ui";
import { FormMessage } from "@/components/dashboard/parts";
import { sellerCard, sellerInput, sellerLabel, sellerPrimaryBtn, sellerQuietBtn } from "@/components/market/seller-ui";
import type { ThreadMessage } from "@/lib/market/booking-messages";

interface Thread {
  messages: ThreadMessage[];
  canSend: boolean;
}

/** Messages between the buyer and the seller of one booking. `other` is who the reader is writing to. */
export function BookingThread({ bookingId, initial, other }: { bookingId: string; initial: Thread; other: string }) {
  const url = "/api/market/bookings/" + encodeURIComponent(bookingId) + "/messages";
  const [thread, setThread] = useState(initial);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function load(body?: string) {
    setBusy(true);
    setError(null);
    const r = await apiRequest<Thread>(url, body === undefined ? {} : { method: "POST", body: { body } });
    if (r.ok) {
      setThread(r.data);
      if (body !== undefined) setText("");
    } else setError(r.error);
    setBusy(false);
  }

  return (
    <section className={sellerCard} aria-labelledby={"messages-" + bookingId} data-testid="booking-thread">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id={"messages-" + bookingId} className="font-bold text-navy">Messages</h2>
        <button type="button" className={sellerQuietBtn} disabled={busy} onClick={() => load()}>Check for new messages</button>
      </div>
      {thread.messages.length === 0 ? (
        <p className="mt-3 text-sm text-ink-soft">No messages yet. Only you, {other} and our team can read what&apos;s written here.</p>
      ) : (
        <ul className="mt-4 max-h-96 space-y-3 overflow-y-auto" aria-label={"Messages with " + other}>
          {thread.messages.map((m) => (
            <li key={m.id} className={"max-w-[85%] rounded-xl p-3 " + (m.ours ? "ml-auto bg-navy/5" : "bg-slate-50")}>
              <p className="text-xs text-ink-soft"><span className="font-bold text-navy">{m.from}</span>, <When value={m.sentAt} time /></p>
              <p className="mt-1 whitespace-pre-wrap break-words text-sm text-ink">{m.body}</p>
            </li>
          ))}
        </ul>
      )}
      {thread.canSend ? (
        <form className="mt-4" onSubmit={(e) => { e.preventDefault(); if (text.trim()) void load(text); }}>
          <label htmlFor={"message-" + bookingId} className={sellerLabel}>Write to {other}</label>
          <textarea id={"message-" + bookingId} className={sellerInput} rows={3} maxLength={5000} value={text} onChange={(e) => setText(e.target.value)} disabled={busy} />
          <button type="submit" className={sellerPrimaryBtn + " mt-3"} disabled={busy || !text.trim()}>{busy ? "Sending..." : "Send"}</button>
        </form>
      ) : (
        <p className="mt-4 text-sm text-ink-soft">Only the owner and managers can write to a buyer.</p>
      )}
      <div aria-live="polite">{error && <div className="mt-3"><FormMessage ok={false}>{error}</FormMessage></div>}</div>
    </section>
  );
}
