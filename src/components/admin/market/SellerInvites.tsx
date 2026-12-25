// Inviting sellers from the admin sellers page: the form, the one-time link and the list of invitations.
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { StatusChip, type Tone } from "@/components/dashboard/parts";
import type { InviteStatusName } from "@/lib/market/invite-rules";
import { ConfirmDialog, ErrorState, TestBadge, apiRequest, cardCls, fmtDate, inputCls, labelCls, primaryBtn, quietBtn, useApi } from "./ui";

type Mail = { emailSent: boolean; emailSimulated: boolean };
type Invited = { kind: "invitation"; invitation: { id: string; email: string; expiresAt: string }; inviteUrl: string } & Mail;
type Added = { kind: "seller"; seller: { id: string; displayName: string } } & Mail;

function mailText(m: Mail, to: string): string {
  if (m.emailSimulated) return "This is the Preview site, so no email was really sent.";
  return m.emailSent ? `We emailed ${to}.` : "The email didn't go out, so you'll need to tell them yourself.";
}

/** Shows a new link. Only its hash is stored, so this is the one chance to copy it. */
function LinkCard({ result, onDone }: { result: Invited; onDone: () => void }) {
  const [copied, setCopied] = useState<"yes" | "failed" | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => heading.current?.focus(), []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(result.inviteUrl);
      setCopied("yes");
    } catch {
      field.current?.select();
      setCopied("failed");
    }
  }

  return (
    <section className={`${cardCls} mx-auto mb-6 max-w-3xl`} aria-labelledby="invite-link-title">
      <h2 id="invite-link-title" ref={heading} tabIndex={-1} className="font-display text-xl font-normal text-slate-900 outline-none dark:text-slate-100">Invitation ready for {result.invitation.email}</h2>
      <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">{mailText(result, result.invitation.email)} The link works until {fmtDate(result.invitation.expiresAt)}, and only for that email address.</p>
      <div className="mt-4 flex flex-wrap items-end gap-3">
        <div className="min-w-[14rem] flex-1">
          <label htmlFor="invite-link" className={labelCls}>Invitation link</label>
          <input id="invite-link" ref={field} readOnly value={result.inviteUrl} onFocus={(e) => e.target.select()} aria-describedby="invite-link-help" className={inputCls} />
        </div>
        <button type="button" onClick={copy} className={primaryBtn}>Copy link</button>
        <button type="button" onClick={onDone} className={quietBtn}>Done</button>
      </div>
      <p id="invite-link-help" className="mt-2 text-xs text-slate-500 dark:text-slate-400">We only show this once. If you lose it, resend the invitation to get a new one.</p>
      <p role="status" className="mt-2 text-sm font-semibold text-slate-700 dark:text-slate-200">{copied === "yes" ? "Copied." : copied === "failed" ? "Your browser blocked copying. The link is selected, so you can copy it yourself." : ""}</p>
    </section>
  );
}

export function InviteSeller({ marketOn, onSent, onDone }: { marketOn: boolean; onSent: () => void; onDone: () => void }) {
  const [form, setForm] = useState({ email: "", displayName: "", tier: "NEW", isTest: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Invited | Added | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await apiRequest<Invited | Added>("/api/admin/market/invitations", { method: "POST", body: { ...form, email: form.email.trim(), displayName: form.displayName.trim() } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setResult(res.data);
    onSent();
  }

  if (result?.kind === "invitation") return <LinkCard result={result} onDone={onDone} />;
  if (result) {
    return (
      <section className={`${cardCls} mx-auto mb-6 max-w-3xl`} role="status">
        <p className="text-sm font-semibold text-green-800 dark:text-green-300">{result.seller.displayName} was added as a draft seller.</p>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">They already had an account, so they don&apos;t need an invitation link. {mailText(result, form.email.trim())}</p>
        <div className="mt-3 flex gap-2">
          <Link href={`/admin/market/sellers/${result.seller.id}`} className={primaryBtn}>Open seller</Link>
          <button type="button" className={quietBtn} onClick={onDone}>Done</button>
        </div>
      </section>
    );
  }

  return (
    <form id="invite-seller" onSubmit={submit} className={`${cardCls} mx-auto mb-6 max-w-3xl`} aria-label="Invite a seller">
      <h2 className="font-display text-xl font-normal text-slate-900 dark:text-slate-100">Invite a seller</h2>
      <p className="mt-1 text-sm text-slate-500 dark:text-slate-300">If they have an account, we set them up right away. If they don&apos;t, they get a link to make one.</p>
      {!marketOn && <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100">The marketplace is off. They can accept now, but their seller page won&apos;t open until you switch it on.</p>}
      <fieldset disabled={busy} className="mt-4 grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <label htmlFor="inv-email" className={labelCls}>Email</label>
          <input id="inv-email" type="email" required maxLength={320} autoComplete="off" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} className={inputCls} />
        </div>
        <div>
          <label htmlFor="inv-name" className={labelCls}>Shop name</label>
          <input id="inv-name" required maxLength={120} value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.target.value })} aria-describedby="inv-name-help" className={inputCls} />
          <p id="inv-name-help" className="mt-1 text-xs text-slate-500 dark:text-slate-400">We make the web address from this. You can change both later.</p>
        </div>
        <div>
          <label htmlFor="inv-tier" className={labelCls}>Tier</label>
          <select id="inv-tier" value={form.tier} onChange={(e) => setForm({ ...form, tier: e.target.value })} className={inputCls}>
            <option value="NEW">New</option>
            <option value="TRUSTED">Trusted</option>
            <option value="TOP">Top</option>
          </select>
        </div>
        <div className="sm:col-span-2">
          <label className="flex items-start gap-2 text-sm font-semibold text-slate-700 dark:text-slate-200">
            <input type="checkbox" checked={form.isTest} onChange={(e) => setForm({ ...form, isTest: e.target.checked })} aria-describedby="inv-test-help" className="mt-0.5 h-4 w-4" />
            This is a test seller
          </label>
          <p id="inv-test-help" className="ml-6 mt-1 text-xs text-slate-500 dark:text-slate-400">They get a Test badge, and money reports will leave them out.</p>
        </div>
      </fieldset>
      {error && <p role="alert" className="mt-4 text-sm font-semibold text-red-700 dark:text-red-300">{error}</p>}
      <div className="mt-5 flex gap-2">
        <button type="submit" disabled={busy} className={primaryBtn}>{busy ? "Sending..." : "Send invitation"}</button>
        <button type="button" onClick={onDone} disabled={busy} className={quietBtn}>Cancel</button>
      </div>
    </form>
  );
}

type Row = { id: string; email: string; displayName: string; isTest: boolean; status: InviteStatusName; expiresAt: string; sentAt: string; acceptedAt: string | null; sellerId: string | null };
type ListResponse = { invitations: Row[]; total: number; page: number; pageSize: number };

const STATUS: Record<InviteStatusName, { tone: Tone; text: string }> = {
  PENDING: { tone: "watch", text: "Waiting for an answer" },
  ACCEPTED: { tone: "ok", text: "Accepted" },
  REVOKED: { tone: "neutral", text: "Revoked" },
  EXPIRED: { tone: "neutral", text: "Expired" },
};

function when(r: Row): string {
  if (r.status === "ACCEPTED" && r.acceptedAt) return "Accepted " + fmtDate(r.acceptedAt);
  return `Sent ${fmtDate(r.sentAt)}` + (r.status === "PENDING" ? `, works until ${fmtDate(r.expiresAt)}` : r.status === "EXPIRED" ? `, expired ${fmtDate(r.expiresAt)}` : "");
}

export function SellerInvitations({ refreshKey }: { refreshKey: number }) {
  const [page, setPage] = useState(1);
  const { state, reload } = useApi<ListResponse>(`/api/admin/market/invitations?page=${page}&k=${refreshKey}`);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState<Invited | null>(null);
  const [revoking, setRevoking] = useState<Row | null>(null);

  async function resend(row: Row) {
    setBusy(true);
    setError(null);
    setLink(null);
    const res = await apiRequest<Invited>("/api/admin/market/invitations/" + encodeURIComponent(row.id), { method: "POST", body: {} });
    setBusy(false);
    if (res.ok) setLink(res.data);
    else setError(res.error);
    reload();
  }

  async function revoke() {
    if (!revoking) return;
    setBusy(true);
    setError(null);
    const res = await apiRequest("/api/admin/market/invitations/" + encodeURIComponent(revoking.id), { method: "DELETE" });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    if (link?.invitation.id === revoking.id) setLink(null);
    setRevoking(null);
    reload();
  }

  return (
    <section aria-labelledby="invitations-title" className="mt-8">
      <h2 id="invitations-title" className="mb-3 font-display text-xl font-normal text-slate-900 dark:text-slate-100">Invitations</h2>
      {link && <LinkCard key={link.inviteUrl} result={link} onDone={() => setLink(null)} />}
      {error && !revoking && <p role="alert" className="mb-3 text-sm font-semibold text-red-700 dark:text-red-300">{error}</p>}
      {state.status === "loading" && <div aria-busy="true" className="h-20 rounded-xl bg-slate-200 motion-safe:animate-pulse dark:bg-slate-800" />}
      {state.status === "error" && <ErrorState message={state.error} onRetry={reload} />}
      {state.status === "ready" && state.data.total === 0 && <p className="text-sm text-slate-500 dark:text-slate-300">No invitations yet. People who already had an account don&apos;t need one, so they won&apos;t show here.</p>}
      {state.status === "ready" && state.data.total > 0 && (
        <>
          <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white dark:divide-slate-700 dark:border-slate-700 dark:bg-slate-800" aria-label="Seller invitations">
            {state.data.invitations.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-800 dark:text-slate-100">
                    <span className="break-words">{r.displayName}</span>
                    <StatusChip tone={STATUS[r.status].tone}>{STATUS[r.status].text}</StatusChip>
                    {r.isTest && <TestBadge />}
                  </p>
                  <p className="mt-0.5 break-all text-sm text-slate-600 dark:text-slate-300">{r.email}</p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">{when(r)}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {r.sellerId && <Link href={`/admin/market/sellers/${r.sellerId}`} className={quietBtn}>Open seller</Link>}
                  {(r.status === "PENDING" || r.status === "EXPIRED") && <button type="button" disabled={busy} onClick={() => resend(r)} className={quietBtn}>Resend<span className="sr-only"> the invitation to {r.email}</span></button>}
                  {r.status === "PENDING" && <button type="button" disabled={busy} onClick={() => { setError(null); setRevoking(r); }} className={quietBtn}>Revoke<span className="sr-only"> the invitation to {r.email}</span></button>}
                </div>
              </li>
            ))}
          </ul>
          {state.data.total > state.data.pageSize && (
            <div className="mt-3 flex items-center gap-2 text-sm text-slate-500 dark:text-slate-300">
              <button type="button" className={quietBtn} disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Newer</button>
              <span>Page {state.data.page} of {Math.ceil(state.data.total / state.data.pageSize)}</span>
              <button type="button" className={quietBtn} disabled={page * state.data.pageSize >= state.data.total} onClick={() => setPage((p) => p + 1)}>Older</button>
            </div>
          )}
        </>
      )}
      <ConfirmDialog
        open={revoking !== null}
        title={`Revoke the invitation to ${revoking?.email ?? "this person"}?`}
        confirmLabel="Revoke invitation"
        tone="danger"
        busy={busy}
        error={error}
        onCancel={() => { setRevoking(null); setError(null); }}
        onConfirm={revoke}
      >
        <p>Their link stops working right away. You can invite them again later.</p>
      </ConfirmDialog>
    </section>
  );
}
