import { Fragment, useEffect, useState } from "react";
import Head from "next/head";
import Link from "next/link";
import { useRouter } from "next/router";
import { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { isTestEmail } from "@/lib/testContacts";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { FilterStatCard, FreshnessBar, HeroCard, StatusChip } from "@/components/dashboard/parts";
import {
  filterUsers,
  parseUserFilter,
  summarizeUsers,
  userNotes,
  RECENT_DAYS,
  type UserFilter,
} from "@/lib/user-list-insights";
import type { NextPageWithLayout } from "@/types/next";

// SP-67 Stage 4 — UserMembership isn't known to the local Prisma client yet.
type UsersMembershipDb = {
  userMembership: {
    findMany: (a: Record<string, unknown>) => Promise<{ userId: string }[]>;
  };
};

const MEMBERSHIP_ROLES = ["CONSUMER", "MEMBER", "PROVIDER", "AMBASSADOR", "AFFILIATE"] as const;
const ADMIN_ROLE_OPTIONS = ["NONE", "ADMIN", "SUPER_ADMIN"] as const;

const MEMBERSHIP_LABEL: Record<string, string> = {
  CONSUMER: "Consumer",
  MEMBER: "Member",
  PROVIDER: "Service Provider",
  AMBASSADOR: "Brand Ambassador",
  AFFILIATE: "Affiliate",
};

const ADMIN_LABEL: Record<string, string> = {
  NONE: "None",
  ADMIN: "Admin",
  SUPER_ADMIN: "Super Admin",
};

const MEMBERSHIP_BADGE: Record<string, string> = {
  CONSUMER: "bg-slate-100 text-slate-600 dark:bg-slate-700 dark:text-slate-300",
  MEMBER: "bg-navy/10 text-navy dark:text-sky-300",
  PROVIDER: "bg-sky-100 text-sky-700 dark:bg-sky-900 dark:text-sky-300",
  AMBASSADOR: "bg-violet-100 text-violet-700",
};

const ADMIN_BADGE: Record<string, string> = {
  NONE: "bg-slate-100 text-slate-500 dark:bg-slate-700 dark:text-slate-300",
  ADMIN: "bg-amber/15 text-amber-dark border border-amber/30 dark:text-amber-200",
  SUPER_ADMIN: "bg-amber/30 text-amber-dark border border-amber/50 font-bold dark:text-amber-200",
};

interface UserRow {
  id: string;
  name: string | null;
  email: string;
  role: string;
  adminRole: string;
  createdAt: string;
  hasMembership: boolean;
  emailVerified: string | null;
}

interface Props {
  users: UserRow[];
  myId: string;
  myAdminRole: string;
  loadedAt: string;
}

const AdminUsersPage: NextPageWithLayout<Props> = ({ users: initialUsers, myId, myAdminRole, loadedAt }) => {
  const router = useRouter();
  const [users, setUsers] = useState(initialUsers);
  // A refresh loads new rows; take them in.
  useEffect(() => setUsers(initialUsers), [initialUsers]);
  const [saving, setSaving] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ id: string; ok: boolean; msg: string } | null>(null);
  const [passwordPanelFor, setPasswordPanelFor] = useState<string | null>(null);
  const [passwordDraft, setPasswordDraft] = useState("");
  const [settingPassword, setSettingPassword] = useState<string | null>(null);
  const [passwordFeedback, setPasswordFeedback] = useState<{ id: string; ok: boolean; msg: string } | null>(null);
  const [verifyingEmail, setVerifyingEmail] = useState<string | null>(null);
  const [resendingVerification, setResendingVerification] = useState<string | null>(null);
  // View state lives in the address (?filter=&q=&show=test) so a link or a reload keeps it.
  // Local state is the source of truth so controls respond at once; the URL just follows.
  const [filter, setFilter] = useState<UserFilter>(() => parseUserFilter(router.query.filter));
  const [search, setSearch] = useState(() => (typeof router.query.q === "string" ? router.query.q : ""));
  const [showTest, setShowTest] = useState(() => router.query.show === "test");

  function syncUrl(next: { filter: UserFilter; q: string; showTest: boolean }) {
    const query: Record<string, string> = {};
    if (next.filter !== "all") query.filter = next.filter;
    if (next.q.trim()) query.q = next.q.trim();
    if (next.showTest) query.show = "test";
    void router.replace({ pathname: router.pathname, query }, undefined, { shallow: true, scroll: false });
  }
  function changeFilter(f: UserFilter) {
    const next = filter === f ? "all" : f;
    setFilter(next);
    syncUrl({ filter: next, q: search, showTest });
  }
  function changeSearch(q: string) {
    setSearch(q);
    syncUrl({ filter, q, showTest });
  }
  function changeShowTest(v: boolean) {
    setShowTest(v);
    syncUrl({ filter, q: search, showTest: v });
  }
  function clearView() {
    setFilter("all");
    setSearch("");
    syncUrl({ filter: "all", q: "", showTest });
  }

  const iAmSuperAdmin = myAdminRole === "SUPER_ADMIN";
  const baseUsers = showTest ? users : users.filter((u) => !isTestEmail(u.email));
  const hiddenTest = showTest ? 0 : users.length - baseUsers.length;
  const summary = summarizeUsers(baseUsers, loadedAt);
  const visibleUsers = filterUsers(baseUsers, filter, search, loadedAt);
  const notes = userNotes(summary, hiddenTest);
  const narrowed = filter !== "all" || search.trim() !== "";

  async function verifyEmail(userId: string) {
    setVerifyingEmail(userId);
    try {
      const res = await fetch(`/api/admin/users/${userId}/verify-email`, { method: "POST" });
      if (res.ok) {
        setUsers((prev) => prev.map((u) => (u.id === userId ? { ...u, emailVerified: new Date().toISOString() } : u)));
        setPasswordFeedback({ id: userId, ok: true, msg: "Email verified" });
        setTimeout(() => setPasswordFeedback(null), 2000);
      } else {
        const data = await res.json();
        setPasswordFeedback({ id: userId, ok: false, msg: data.error ?? "Failed" });
      }
    } catch {
      setPasswordFeedback({ id: userId, ok: false, msg: "Network error" });
    } finally {
      setVerifyingEmail(null);
    }
  }

  async function resendVerification(userId: string) {
    setResendingVerification(userId);
    try {
      const res = await fetch(`/api/admin/users/${userId}/resend-verification-email`, { method: "POST" });
      if (res.ok) {
        setPasswordFeedback({ id: userId, ok: true, msg: "Verification email sent" });
        setTimeout(() => setPasswordFeedback(null), 2000);
      } else {
        const data = await res.json();
        setPasswordFeedback({ id: userId, ok: false, msg: data.error ?? "Failed" });
      }
    } catch {
      setPasswordFeedback({ id: userId, ok: false, msg: "Network error" });
    } finally {
      setResendingVerification(null);
    }
  }

  async function submitPassword(userId: string) {
    if (passwordDraft.length < 8) {
      setPasswordFeedback({ id: userId, ok: false, msg: "At least 8 characters" });
      return;
    }
    setSettingPassword(userId);
    setPasswordFeedback(null);
    try {
      const res = await fetch(`/api/admin/users/${userId}/set-password`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: passwordDraft }),
      });
      const data = await res.json();
      if (!res.ok) {
        setPasswordFeedback({ id: userId, ok: false, msg: data.error ?? "Failed" });
      } else {
        setPasswordFeedback({ id: userId, ok: true, msg: "Password set" });
        setPasswordDraft("");
        setTimeout(() => {
          setPasswordFeedback(null);
          setPasswordPanelFor(null);
        }, 2000);
      }
    } catch {
      setPasswordFeedback({ id: userId, ok: false, msg: "Network error" });
    } finally {
      setSettingPassword(null);
    }
  }

  async function updateField(userId: string, field: "role" | "adminRole", value: string) {
    setSaving(userId);
    setFeedback(null);
    try {
      const res = await fetch(`/api/admin/users/${userId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [field]: value }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback({ id: userId, ok: false, msg: data.error ?? "Failed" });
      } else {
        setUsers((prev) => prev.map((u) => (u.id === userId ? { ...u, [field]: value } : u)));
        setFeedback({ id: userId, ok: true, msg: "Saved" });
        setTimeout(() => setFeedback(null), 2500);
      }
    } catch {
      setFeedback({ id: userId, ok: false, msg: "Network error" });
    } finally {
      setSaving(null);
    }
  }

  return (
    <div>
      <Head><title>Users — Admin</title></Head>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-display font-normal text-slate-900 dark:text-slate-100">Users</h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
            {iAmSuperAdmin
              ? "Membership and staff access can be edited independently."
              : "Change a member's role or help them sign in."}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-4">
          <FreshnessBar loadedAt={loadedAt} />
          {iAmSuperAdmin && (
            <Link
              href="/admin/team"
              className="whitespace-nowrap text-sm font-semibold text-navy hover:underline dark:text-sky-300"
            >
              Invite a new admin →
            </Link>
          )}
        </div>
      </div>

      <HeroCard
        eyebrow="Registered users"
        value={summary.total}
        line={
          summary.recent > 0
            ? `${summary.recent} ${summary.recent === 1 ? "person" : "people"} joined in the last ${RECENT_DAYS} days.`
            : `Nobody has joined in the last ${RECENT_DAYS} days.`
        }
        href="/admin/users/grant-membership"
        linkLabel="Grant a membership"
        needsAction={false}
      />

      {notes.length > 0 && (
        <ul className="mb-8 divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200 bg-white dark:divide-slate-700 dark:border-slate-700 dark:bg-slate-800">
          {notes.map((n) => (
            <li key={n.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3.5">
              <StatusChip tone={n.tone}>Keep an eye on</StatusChip>
              <p className="min-w-0 flex-1 text-sm text-slate-800 dark:text-slate-100">{n.text}</p>
              <button
                type="button"
                onClick={() => (n.id === "unverified" ? changeFilter("unverified") : changeShowTest(true))}
                className="text-sm font-semibold text-navy underline underline-offset-2 hover:text-navy-dark dark:text-sky-300 dark:hover:text-sky-200"
              >
                {n.linkLabel}
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="mb-8 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <FilterStatCard label="Unverified email" value={summary.unverified} active={filter === "unverified"} onClick={() => changeFilter("unverified")} />
        <FilterStatCard label="Staff access" value={summary.staff} active={filter === "staff"} onClick={() => changeFilter("staff")} />
        <FilterStatCard label="With a membership" value={summary.membership} active={filter === "membership"} onClick={() => changeFilter("membership")} />
        <FilterStatCard label="Joined recently" value={summary.recent} hint={`Last ${RECENT_DAYS} days`} active={filter === "recent"} onClick={() => changeFilter("recent")} />
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-x-6 gap-y-3">
        <div className="flex items-center gap-2">
          <label htmlFor="user-search" className="text-sm font-medium text-slate-700 dark:text-slate-200">
            Search
          </label>
          <input
            id="user-search"
            type="search"
            value={search}
            onChange={(e) => changeSearch(e.target.value)}
            placeholder="Name or email"
            className="w-64 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 focus:border-navy focus:outline-none dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-sky-400"
          />
        </div>
        <label className="flex items-center gap-2 whitespace-nowrap text-sm text-slate-600 dark:text-slate-300">
          <input
            type="checkbox"
            checked={showTest}
            onChange={(e) => changeShowTest(e.target.checked)}
            className="rounded border-slate-300 dark:border-slate-600"
          />
          Show test/QA accounts
        </label>
        <p role="status" className="text-sm text-slate-600 dark:text-slate-300">
          {narrowed ? `Showing ${visibleUsers.length} of ${baseUsers.length}` : `${baseUsers.length} ${baseUsers.length === 1 ? "user" : "users"}`}
          {narrowed && (
            <button
              type="button"
              onClick={clearView}
              className="ml-3 font-semibold text-navy underline underline-offset-2 hover:text-navy-dark dark:text-sky-300"
            >
              Clear
            </button>
          )}
        </p>
      </div>

      {visibleUsers.length === 0 && (
        <div className="mb-8 rounded-xl border border-dashed border-slate-300 bg-white px-6 py-10 text-center dark:border-slate-600 dark:bg-slate-800">
          <svg aria-hidden="true" viewBox="0 0 48 48" className="mx-auto h-10 w-10 text-slate-400" fill="none" stroke="currentColor" strokeWidth="2">
            <circle cx="21" cy="21" r="12" />
            <path d="M30 30l10 10" strokeLinecap="round" />
          </svg>
          <p className="mt-3 text-sm text-slate-700 dark:text-slate-200">No users match this view.</p>
          {narrowed && (
            <button
              type="button"
              onClick={clearView}
              className="mt-2 text-sm font-semibold text-navy underline underline-offset-2 dark:text-sky-300"
            >
              Clear the search and filter
            </button>
          )}
        </div>
      )}

      <div className={`overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800 ${visibleUsers.length === 0 ? "hidden" : ""}`}>
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 dark:divide-slate-700">
            <thead className="bg-slate-50 dark:bg-slate-900">
              <tr>
                <th scope="col" className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">User</th>
                <th scope="col" className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Membership role
                </th>
                <th scope="col" className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Staff access
                  {iAmSuperAdmin && <span className="ml-1.5 text-[10px] font-normal normal-case text-amber-dark dark:text-amber">(Super Admin only)</span>}
                </th>
                <th scope="col" className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Joined</th>
                <th scope="col" className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
              {visibleUsers.map((user) => {
                const isMe = user.id === myId;
                const targetIsSuperAdmin = user.adminRole === "SUPER_ADMIN";
                const canEditMembership = !isMe && !(targetIsSuperAdmin && !iAmSuperAdmin);
                const canEditAdmin = iAmSuperAdmin && !isMe;
                const canSetPassword = !isMe && !(targetIsSuperAdmin && !iAmSuperAdmin);
                const fb = feedback?.id === user.id ? feedback : null;
                const pwFb = passwordFeedback?.id === user.id ? passwordFeedback : null;
                const panelOpen = passwordPanelFor === user.id;

                return (
                  <Fragment key={user.id}>
                  <tr className="hover:bg-slate-50 dark:hover:bg-slate-700">
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <div>
                          <p className="text-sm font-medium text-slate-900 dark:text-slate-100">{user.name ?? "—"}</p>
                          <p className="text-xs text-slate-500 dark:text-slate-400">{user.email}</p>
                        </div>
                        {isMe && (
                          <span className="rounded-full bg-slate-200 px-2 py-0.5 text-[10px] font-semibold text-slate-500 dark:bg-slate-600 dark:text-slate-400">
                            you
                          </span>
                        )}
                        {user.hasMembership && (
                          <Link
                            href="/admin/memberships"
                            title="View membership"
                            className="rounded-full bg-navy/10 px-2 py-0.5 text-[10px] font-semibold text-navy hover:bg-navy/20 dark:text-sky-300"
                          >
                            Membership →
                          </Link>
                        )}
                      </div>
                    </td>

                    {/* Membership role */}
                    <td className="px-4 py-3">
                      {canEditMembership ? (
                        <select
                          value={user.role}
                          aria-label={`Membership role for ${user.email}`}
                          disabled={saving === user.id}
                          onChange={(e) => updateField(user.id, "role", e.target.value)}
                          className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs font-medium text-slate-700 focus:border-navy focus:outline-none disabled:opacity-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:focus:border-sky-400"
                        >
                          {MEMBERSHIP_ROLES.map((r) => (
                            <option key={r} value={r}>{MEMBERSHIP_LABEL[r]}</option>
                          ))}
                        </select>
                      ) : (
                        <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ${MEMBERSHIP_BADGE[user.role] ?? "bg-slate-100 text-slate-600 dark:bg-slate-700 dark:text-slate-300"}`}>
                          {MEMBERSHIP_LABEL[user.role] ?? user.role}
                        </span>
                      )}
                    </td>

                    {/* Staff access (adminRole) */}
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        {canEditAdmin ? (
                          <select
                            value={user.adminRole}
                            aria-label={`Staff access for ${user.email}`}
                            disabled={saving === user.id}
                            onChange={(e) => updateField(user.id, "adminRole", e.target.value)}
                            className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs font-medium text-slate-700 focus:border-navy focus:outline-none disabled:opacity-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:focus:border-sky-400"
                          >
                            {ADMIN_ROLE_OPTIONS.map((r) => (
                              <option key={r} value={r}>{ADMIN_LABEL[r]}</option>
                            ))}
                          </select>
                        ) : (
                          <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ${ADMIN_BADGE[user.adminRole] ?? "bg-slate-100 text-slate-500 dark:bg-slate-700 dark:text-slate-300"}`}>
                            {ADMIN_LABEL[user.adminRole] ?? user.adminRole}
                          </span>
                        )}
                        {saving === user.id && <span className="text-xs text-slate-500 dark:text-slate-400">Saving…</span>}
                        {fb && (
                          <span role={fb.ok ? "status" : "alert"} className={`text-xs ${fb.ok ? "text-green-700 dark:text-green-400" : "text-red-700 dark:text-red-400"}`}>
                            {fb.msg}
                          </span>
                        )}
                      </div>
                    </td>

                    <td className="px-4 py-3 text-xs text-slate-500 dark:text-slate-400">
                      {new Date(user.createdAt).toLocaleDateString()}
                    </td>

                    <td className="px-4 py-3">
                      <div className="flex flex-col items-start gap-1">
                        {canSetPassword && (
                          <button
                            type="button"
                            onClick={() => {
                              setPasswordDraft("");
                              setPasswordFeedback(null);
                              setPasswordPanelFor(panelOpen ? null : user.id);
                            }}
                            className="text-xs font-medium text-navy hover:underline dark:text-sky-300"
                          >
                            {panelOpen ? "Cancel" : "Set password"}
                          </button>
                        )}
                        {!user.emailVerified && (
                          <div className="flex items-center gap-1.5">
                            <span className="rounded-full bg-red-100 px-1.5 py-0.5 text-[10px] font-semibold text-red-700 dark:bg-red-900 dark:text-red-300">
                              Unverified
                            </span>
                            {canSetPassword && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => resendVerification(user.id)}
                                  disabled={resendingVerification === user.id}
                                  className="text-xs font-medium text-navy hover:underline disabled:opacity-50 dark:text-sky-300"
                                >
                                  {resendingVerification === user.id ? "Sending…" : "Resend email"}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => verifyEmail(user.id)}
                                  disabled={verifyingEmail === user.id}
                                  className="text-xs font-medium text-navy hover:underline disabled:opacity-50 dark:text-sky-300"
                                >
                                  {verifyingEmail === user.id ? "Verifying…" : "Verify email"}
                                </button>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    </td>
                  </tr>
                  {panelOpen && (
                    <tr className="bg-slate-50 dark:bg-slate-900">
                      <td colSpan={5} className="px-4 py-3">
                        <div className="flex items-center gap-2">
                          <span className="text-xs text-slate-500 dark:text-slate-400">
                            New password for <span className="font-medium text-slate-700 dark:text-slate-200">{user.email}</span>:
                          </span>
                          <input
                            type="text"
                            value={passwordDraft}
                            onChange={(e) => setPasswordDraft(e.target.value)}
                            placeholder="At least 8 characters"
                            aria-label={`New password for ${user.email}`}
                            autoComplete="new-password"
                            disabled={settingPassword === user.id}
                            className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs focus:border-navy focus:outline-none disabled:opacity-50 dark:border-slate-600 dark:bg-slate-800 dark:focus:border-sky-400"
                          />
                          <button
                            type="button"
                            onClick={() => submitPassword(user.id)}
                            disabled={settingPassword === user.id}
                            className="rounded-md bg-navy px-3 py-1.5 text-xs font-medium text-white hover:bg-navy/90 disabled:opacity-50 dark:bg-sky-700 dark:hover:bg-sky-800"
                          >
                            {settingPassword === user.id ? "Saving…" : "Save password"}
                          </button>
                          {pwFb && (
                            <span role={pwFb.ok ? "status" : "alert"} className={`text-xs ${pwFb.ok ? "text-green-700 dark:text-green-400" : "text-red-700 dark:text-red-400"}`}>
                              {pwFb.msg}
                            </span>
                          )}
                        </div>
                        <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
                          Shown here so you can read it and hand it to the account holder directly (e.g. by phone) — it is not emailed anywhere by this action.
                        </p>
                      </td>
                    </tr>
                  )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

AdminUsersPage.getLayout = (page) => <AdminLayout>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps = async (context) => {
  const session = await getServerSession(context.req, context.res, authOptions);
  if (!session || !["ADMIN", "SUPER_ADMIN"].includes(session.user.adminRole)) {
    return { redirect: { destination: `/signin?callbackUrl=${encodeURIComponent(context.resolvedUrl)}`, permanent: false } };
  }

  const [users, memberships] = await Promise.all([
    db.user.findMany({
      orderBy: { createdAt: "desc" },
      select: { id: true, name: true, email: true, role: true, adminRole: true, createdAt: true, emailVerified: true },
    }),
    (db as never as UsersMembershipDb).userMembership.findMany({ select: { userId: true } }),
  ]);

  const membershipUserIds = new Set(memberships.map((m) => m.userId));
  const usersWithMembership = users.map((u) => ({ ...u, hasMembership: membershipUserIds.has(u.id) }));

  return {
    props: {
      users: JSON.parse(JSON.stringify(usersWithMembership)),
      myId: session.user.id,
      myAdminRole: session.user.adminRole,
      loadedAt: new Date().toISOString(),
    },
  };
};

export default AdminUsersPage;
