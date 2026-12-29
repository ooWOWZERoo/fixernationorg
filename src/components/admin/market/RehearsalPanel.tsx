import { useState } from "react";
import { apiRequest } from "@/components/admin/market/ui";
import type { RehearsalState } from "@/lib/market/flags-core";
import type { RehearsalView } from "@/lib/market/rehearsal";
import { MAX_REHEARSAL_ENTRIES, type RehearsalList } from "@/lib/market/rehearsal-core";

const STATE_TEXT: Record<RehearsalState, string> = {
  off: "Rehearsal is off. Nobody can check out through it.",
  active: "Rehearsal is on. Only the buyers below can check out, and only with the sellers below.",
  unused: "Rehearsal is still switched on, but it does nothing while checkout is on. If checkout is turned off, it starts again. Turn it off if you're done with it.",
  blocked: "Rehearsal is switched on but isn't working, so nobody can check out. The marketplace has to be on. On the production site it also needs the unlock, live Stripe mode and automatic tax.",
};

const BUYER_TEXT: Record<RehearsalView["buyers"][number]["state"], string> = {
  ready: "Can take part",
  no_account: "No account with this email yet",
  not_verified: "This account's email isn't verified, so it can't check out",
};

const FIELDS: { list: RehearsalList; label: string; help: string; unit: string }[] = [
  { list: "buyerEmails", label: "Rehearsal buyers", unit: "buyers", help: "One email per line. It has to be the verified email on the buyer's account." },
  { list: "sellerIds", label: "Rehearsal sellers", unit: "sellers", help: "One seller id per line. It's the last part of the web address on the seller's admin page. Test sellers can't be added." },
];

export function RehearsalPanel({ initial, state, canEdit }: { initial: RehearsalView; state: RehearsalState; canEdit: boolean }) {
  const [view, setView] = useState(initial);
  const [drafts, setDrafts] = useState<Partial<Record<RehearsalList, string>>>({});
  const [saving, setSaving] = useState<RehearsalList | null>(null);
  const [message, setMessage] = useState<{ list: RehearsalList; ok: boolean; text: string } | null>(null);
  const saved: Record<RehearsalList, string> = { buyerEmails: view.buyers.map((b) => b.email).join("\n"), sellerIds: view.sellers.map((s) => s.id).join("\n") };
  const notes: Record<RehearsalList, { id: string; text: string }[]> = {
    buyerEmails: view.buyers.map((b) => ({ id: b.email, text: b.email + ": " + BUYER_TEXT[b.state] })),
    sellerIds: view.sellers.map((s) => ({ id: s.id, text: s.name === null ? s.id + ": not found on this site" : s.name + ": " + (s.status === "ACTIVE" ? "active" : "not active, so nobody can buy from them") })),
  };

  async function save(list: RehearsalList) {
    setSaving(list);
    setMessage(null);
    const res = await apiRequest<{ rehearsal: RehearsalView }>("/api/admin/market/flags", { method: "POST", body: { list, values: (drafts[list] ?? saved[list]).split("\n") } });
    setSaving(null);
    if (!res.ok) return setMessage({ list, ok: false, text: res.error });
    setView(res.data.rehearsal);
    setDrafts((d) => ({ ...d, [list]: undefined }));
    setMessage({ list, ok: true, text: "Saved." });
  }

  return (
    <section aria-labelledby="rehearsal-title" data-testid="rehearsal-panel" className="mt-6 rounded-xl border border-navy/10 bg-white p-5 dark:border-slate-700 dark:bg-slate-800 sm:p-6">
      <h2 id="rehearsal-title" className="font-display text-2xl font-normal text-navy dark:text-white">Rehearsal</h2>
      <p className="mt-2 max-w-3xl text-sm text-ink-soft dark:text-slate-300">
        Try checkout with a few people before the launch gate is signed. Turn it on under Switches once both lists are filled in. It doesn&apos;t sign anything.
        {!canEdit && " Only a Super Admin can change these lists."}
      </p>
      <p role="status" className="mt-3 text-sm font-semibold text-navy dark:text-white">{STATE_TEXT[state]}</p>
      <div className="mt-4 grid gap-6 lg:grid-cols-2">
        {FIELDS.map(({ list, label, help, unit }) => {
          const id = "rehearsal-" + list;
          const value = drafts[list] ?? saved[list];
          const note = message?.list === list ? message : null;
          return (
            <form key={list} noValidate onSubmit={(e) => { e.preventDefault(); save(list); }}>
              <label htmlFor={id} className="block text-sm font-semibold text-navy dark:text-white">{label}</label>
              <p id={id + "-help"} className="text-xs text-ink-soft dark:text-slate-300">{help} Up to {MAX_REHEARSAL_ENTRIES} {unit}.</p>
              <textarea
                id={id} rows={MAX_REHEARSAL_ENTRIES} value={value} aria-describedby={id + "-help"} disabled={!canEdit || saving !== null} autoComplete="off" spellCheck={false}
                onChange={(e) => setDrafts((d) => ({ ...d, [list]: e.target.value }))}
                className="mt-2 w-full rounded-lg border-navy/15 font-mono text-sm disabled:opacity-60 dark:border-slate-600"
              />
              {notes[list].length > 0 && <ul className="mt-1 space-y-1 text-xs text-ink-soft dark:text-slate-300">{notes[list].map((n) => <li key={n.id} className="break-words">{n.text}</li>)}</ul>}
              {canEdit && value !== saved[list] && (
                <button type="submit" disabled={saving !== null} className="mt-2 rounded-lg border border-navy/15 px-3 py-1.5 text-xs font-bold text-navy hover:bg-cream-panel disabled:opacity-60 dark:border-slate-600 dark:text-sky-200 dark:hover:bg-slate-700">
                  {saving === list ? "Saving..." : "Save " + unit}
                </button>
              )}
              <p role="status" className={`text-sm ${note ? "mt-2" : ""} ${note?.ok ? "text-forest dark:text-green-300" : "text-red-700 dark:text-red-300"}`}>{note?.text}</p>
            </form>
          );
        })}
      </div>
    </section>
  );
}
