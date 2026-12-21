import { useState } from "react";
import Link from "next/link";
import { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { StatStrip, InsightPanel } from "@/components/dashboard/parts";
import { DAY_MS } from "@/lib/admin-stats";
import { isTestEmail } from "@/lib/testContacts";
import { teamInsights } from "@/lib/insights/admin-team";
import type { NextPageWithLayout } from "@/types/next";

interface PendingInvite {
  id: string;
  email: string;
  role: string;
  invitedById: string;
  createdAt: string;
  expiresAt: string;
}

interface TeamSummary {
  admins: number;
  adminsWithMfa: number;
}

interface Props {
  pendingInvites: PendingInvite[];
  teamSummary: TeamSummary | null;
}

const ROLE_LABEL: Record<string, string> = {
  ADMIN: "Admin",
  SUPER_ADMIN: "Super Admin",
};

const ROLE_BADGE: Record<string, string> = {
  SUPER_ADMIN: "bg-amber/20 text-amber-dark border border-amber/30 dark:text-amber-200",
  ADMIN: "bg-navy/10 text-navy border border-navy/20 dark:text-sky-300 dark:border-slate-700",
};

const AdminTeamPage: NextPageWithLayout<Props> = ({
  pendingInvites: initialInvites,
  teamSummary,
}) => {
  const [invites, setInvites] = useState(initialInvites);
  // Invite numbers follow the list on screen, so they stay right after a send or revoke.
  const expiringInvites = invites.filter((i) => new Date(i.expiresAt).getTime() - Date.now() <= 3 * DAY_MS).length;
  const adminsWithoutMfa = teamSummary ? teamSummary.admins - teamSummary.adminsWithMfa : 0;
  const [showForm, setShowForm] = useState(false);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<"ADMIN" | "SUPER_ADMIN">("ADMIN");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [sendSuccess, setSendSuccess] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);

  async function handleSendInvite(e: React.FormEvent) {
    e.preventDefault();
    setSending(true);
    setSendError(null);
    setSendSuccess(null);
    try {
      const res = await fetch("/api/admin/team/invite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: inviteEmail, role: inviteRole }),
      });
      const data = await res.json();
      if (!res.ok) {
        setSendError(data.error ?? "Failed to send invite.");
      } else {
        setInvites((prev) => [data, ...prev]);
        setSendSuccess(`Invite sent to ${inviteEmail}`);
        setInviteEmail("");
        setInviteRole("ADMIN");
        setShowForm(false);
      }
    } catch {
      setSendError("Network error — please try again.");
    } finally {
      setSending(false);
    }
  }

  async function handleRevoke(id: string) {
    if (!confirm("Revoke this invite?")) return;
    setRevoking(id);
    try {
      const res = await fetch(`/api/admin/team/invite/${id}`, { method: "DELETE" });
      if (res.ok) {
        setInvites((prev) => prev.filter((i) => i.id !== id));
      }
    } finally {
      setRevoking(null);
    }
  }

  return (
    <div>
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-display font-normal text-slate-900 dark:text-slate-100">Admin Team</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Invite new admins and manage pending invitations.
          </p>
        </div>
        <button
          onClick={() => { setShowForm((v) => !v); setSendError(null); setSendSuccess(null); }}
          className="rounded-lg bg-navy px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-navy-dark dark:bg-sky-700 dark:hover:bg-sky-800"
        >
          {showForm ? "Cancel" : "Invite admin"}
        </button>
      </div>

      {sendSuccess && (
        <div className="mb-6 rounded-lg border border-green-200 bg-green-50 px-4 py-3 text-sm font-medium text-green-700 dark:border-green-900 dark:bg-green-950 dark:text-green-400">
          {sendSuccess}
        </div>
      )}

      {teamSummary && (
        <>
          <InsightPanel insights={teamInsights({ expiringInvites, adminsWithoutMfa })} />
          <StatStrip
            tiles={[
              { label: "Pending invites", value: invites.length, hint: "Sent, not yet accepted" },
              {
                label: "Expiring soon",
                value: expiringInvites,
                hint: "Within 3 days",
                tone: expiringInvites > 0 ? "watch" : undefined,
              },
              { label: "Admins", value: teamSummary.admins, hint: "Admin and Super Admin, real accounts" },
              {
                label: "Admins with MFA",
                value: `${teamSummary.adminsWithMfa} of ${teamSummary.admins}`,
                hint: adminsWithoutMfa > 0 ? `${adminsWithoutMfa} without two-step sign-in` : "Everyone has it on",
                tone: adminsWithoutMfa > 0 ? "action" : undefined,
              },
            ]}
          />
        </>
      )}

      {/* Invite form */}
      {showForm && (
        <div className="mb-8 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-700 dark:bg-slate-800">
          <h2 className="mb-1 text-sm font-semibold text-slate-700 dark:text-slate-200">Send admin invitation</h2>
          <p className="mb-4 text-xs text-slate-500 dark:text-slate-400">
            The recipient will receive an email with a unique setup link. They must not already have an account — use the Users page to promote an existing member.
          </p>
          <form onSubmit={handleSendInvite} className="flex flex-wrap items-end gap-3">
            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-500 dark:text-slate-400">
                Email address
              </label>
              <input
                type="email"
                required
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                placeholder="admin@example.com"
                className="w-full max-w-xs rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 placeholder-slate-400 focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy dark:border-slate-600 dark:text-slate-100 dark:focus:border-sky-400 dark:focus:ring-sky-400"
              />
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-500 dark:text-slate-400">
                Role
              </label>
              <select
                value={inviteRole}
                onChange={(e) => setInviteRole(e.target.value as "ADMIN" | "SUPER_ADMIN")}
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy dark:border-slate-600 dark:text-slate-100 dark:focus:border-sky-400 dark:focus:ring-sky-400"
              >
                <option value="ADMIN">Admin</option>
                <option value="SUPER_ADMIN">Super Admin</option>
              </select>
            </div>
            <button
              type="submit"
              disabled={sending}
              className="rounded-lg bg-navy px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-navy-dark disabled:opacity-50 dark:bg-sky-700 dark:hover:bg-sky-800"
            >
              {sending ? "Sending…" : "Send invite"}
            </button>
          </form>
          {sendError && (
            <p className="mt-3 text-xs text-red-500 dark:text-red-300">{sendError}</p>
          )}
        </div>
      )}

      {/* Current staff lives on the Users page, not duplicated here */}
      <div className="mb-8 rounded-xl border border-slate-200 bg-white px-5 py-4 dark:border-slate-700 dark:bg-slate-800">
        <p className="text-sm text-slate-600 dark:text-slate-300">
          Need to change someone&apos;s existing access?{" "}
          <Link href="/admin/users" className="font-semibold text-navy hover:underline dark:text-sky-300">
            Head to the Users page →
          </Link>
        </p>
      </div>

      {/* Pending invites */}
      {invites.length > 0 && (
        <div id="pending-invites" className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800">
          <div className="border-b border-slate-100 px-5 py-3.5 dark:border-slate-700">
            <h2 className="text-sm font-semibold text-slate-700 dark:text-slate-200">Pending invitations</h2>
          </div>
          <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-100 dark:divide-slate-700">
            <thead className="bg-slate-50 dark:bg-slate-900">
              <tr>
                <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Email</th>
                <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Role</th>
                <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Sent</th>
                <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Expires</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
              {invites.map((inv) => (
                <tr key={inv.id} className="hover:bg-slate-50 dark:hover:bg-slate-700">
                  <td className="px-4 py-3 text-sm text-slate-700 dark:text-slate-200">{inv.email}</td>
                  <td className="px-4 py-3">
                    <span className={`inline-flex items-center rounded-md px-2 py-0.5 text-xs font-semibold ${ROLE_BADGE[inv.role] ?? "bg-slate-100 text-slate-600 dark:bg-slate-700 dark:text-slate-300"}`}>
                      {ROLE_LABEL[inv.role] ?? inv.role}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-500 dark:text-slate-400">
                    {new Date(inv.createdAt).toLocaleDateString()}
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-500 dark:text-slate-400">
                    {new Date(inv.expiresAt).toLocaleDateString()}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <button
                      onClick={() => handleRevoke(inv.id)}
                      disabled={revoking === inv.id}
                      className="text-xs font-semibold text-red-500 hover:text-red-700 disabled:opacity-40 dark:text-red-300 dark:hover:text-red-300"
                    >
                      {revoking === inv.id ? "Revoking…" : "Revoke"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </div>
      )}

      {invites.length === 0 && (
        <div className="rounded-xl border border-slate-200 bg-white px-5 py-8 text-center dark:border-slate-700 dark:bg-slate-800">
          <p className="text-sm text-slate-500 dark:text-slate-400">No pending invitations.</p>
        </div>
      )}
    </div>
  );
};

AdminTeamPage.getLayout = (page) => <AdminLayout>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps = async (context) => {
  const session = await getServerSession(context.req, context.res, authOptions);
  if (!session || session.user.adminRole !== "SUPER_ADMIN") {
    return { redirect: { destination: "/admin", permanent: false } };
  }

  const now = new Date();

  const pendingInvites = await (db as never as { adminInvite: { findMany: (a: unknown) => Promise<unknown[]> } })
    .adminInvite.findMany({
      where: { claimedAt: null, expiresAt: { gt: now } },
      select: { id: true, email: true, role: true, invitedById: true, createdAt: true, expiresAt: true },
      orderBy: { createdAt: "desc" },
    });

  // Admin and MFA counts as numbers only. A failure shows no cards.
  let teamSummary: TeamSummary | null = null;
  try {
    const admins = await db.user.findMany({
      where: { adminRole: { in: ["ADMIN", "SUPER_ADMIN"] } },
      select: { email: true, mfaEnabled: true },
    });
    const real = admins.filter((a) => !isTestEmail(a.email));
    teamSummary = { admins: real.length, adminsWithMfa: real.filter((a) => a.mfaEnabled).length };
  } catch {
    teamSummary = null;
  }

  return {
    props: {
      teamSummary,
      pendingInvites: JSON.parse(JSON.stringify(pendingInvites)),
    },
  };
};

export default AdminTeamPage;
