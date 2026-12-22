import { useState } from "react";
import { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { InsightPanel, Panel, StatusChip } from "@/components/dashboard/parts";
import { setupInsights, setupItems } from "@/lib/insights/admin-settings";
import type { NextPageWithLayout } from "@/types/next";

interface SettingRow {
  key: string;
  value: string;
  updatedAt: string;
}

interface Props {
  settings: SettingRow[];
  adminRole: string;
  currentLogoUrl: string | null;
  // True when every SMTP environment variable is present. The values never leave the server.
  smtpConfigured: boolean | null;
}

type BackfillResult = {
  usersProcessed: number;
  contactsCreated: number;
  contactsLinked: number;
  consentRowsCreated: number;
  skipped: number;
};

const AGREEMENT_SETTINGS = [
  { key: "agreement_accuracy_text", label: "Accuracy agreement text" },
  { key: "agreement_policy_text", label: "Program / conduct policy agreement text" },
  { key: "agreement_contact_text", label: "Contact consent agreement text" },
] as const;

const AdminSettingsPage: NextPageWithLayout<Props> = ({
  settings: initialSettings,
  adminRole,
  currentLogoUrl,
  smtpConfigured,
}) => {
  const [settings, setSettings] = useState(initialSettings);
  const [agreementValues, setAgreementValues] = useState<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    for (const { key } of AGREEMENT_SETTINGS) {
      map[key] = initialSettings.find((s) => s.key === key)?.value ?? "";
    }
    return map;
  });
  const [agreementSaving, setAgreementSaving] = useState<string | null>(null);
  const [agreementFeedback, setAgreementFeedback] = useState<{ key: string; ok: boolean; msg: string } | null>(null);
  const [editing, setEditing] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    key: string;
    ok: boolean;
    msg: string;
  } | null>(null);
  const [newKey, setNewKey] = useState("");
  const [newValue, setNewValue] = useState("");
  const [addSaving, setAddSaving] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  const [backfilling, setBackfilling] = useState(false);
  const [backfillResult, setBackfillResult] = useState<BackfillResult | null>(null);
  const [backfillError, setBackfillError] = useState<string | null>(null);

  const [logoUrl, setLogoUrl] = useState<string | null>(currentLogoUrl);
  const [logoSaving, setLogoSaving] = useState(false);
  const [logoError, setLogoError] = useState<string | null>(null);

  // Setup checklist follows the page state, so it updates after a save, upload or remove.
  const agreementSet = (key: string) => (settings.find((x) => x.key === key)?.value ?? "").trim().length > 0;
  const checklist =
    smtpConfigured === null
      ? []
      : setupItems({
          smtpConfigured,
          logoSet: !!logoUrl,
          accuracyTextSet: agreementSet("agreement_accuracy_text"),
          policyTextSet: agreementSet("agreement_policy_text"),
          contactTextSet: agreementSet("agreement_contact_text"),
        });

  async function runBackfill() {
    if (!confirm("Run Morning Boost consent backfill? This creates Contact + MORNING_BOOST consent rows for all verified users that don't have one yet. Safe to run multiple times.")) return;
    setBackfilling(true);
    setBackfillResult(null);
    setBackfillError(null);
    try {
      const res = await fetch("/api/admin/backfill/morning-boost-consent", { method: "POST" });
      const data = await res.json();
      if (!res.ok) {
        setBackfillError(data.error ?? "Backfill failed.");
      } else {
        setBackfillResult(data as BackfillResult);
      }
    } catch {
      setBackfillError("Network error.");
    } finally {
      setBackfilling(false);
    }
  }

  function flash(key: string, ok: boolean, msg: string) {
    setFeedback({ key, ok, msg });
    setTimeout(() => setFeedback(null), 2500);
  }

  async function saveSetting(key: string) {
    const value = editing[key] ?? settings.find((s) => s.key === key)?.value ?? "";
    setSaving(key);
    try {
      const res = await fetch("/api/admin/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key, value }),
      });
      const data = await res.json();
      if (!res.ok) {
        flash(key, false, data.error ?? "Failed");
      } else {
        setSettings((prev) =>
          prev.map((s) =>
            s.key === key ? { ...s, value, updatedAt: data.updatedAt } : s
          )
        );
        setEditing((prev) => {
          const next = { ...prev };
          delete next[key];
          return next;
        });
        flash(key, true, "Saved");
      }
    } catch {
      flash(key, false, "Network error");
    } finally {
      setSaving(null);
    }
  }

  async function deleteSetting(key: string) {
    if (!confirm(`Delete setting "${key}"?`)) return;
    setDeleting(key);
    try {
      const res = await fetch("/api/admin/settings", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key }),
      });
      if (res.ok) {
        setSettings((prev) => prev.filter((s) => s.key !== key));
      } else {
        const data = await res.json();
        flash(key, false, data.error ?? "Delete failed");
      }
    } catch {
      flash(key, false, "Network error");
    } finally {
      setDeleting(null);
    }
  }

  async function addSetting(e: React.FormEvent) {
    e.preventDefault();
    setAddError(null);
    const key = newKey.trim();
    if (!key) return setAddError("Key is required.");
    if (settings.some((s) => s.key === key))
      return setAddError("A setting with that key already exists.");
    setAddSaving(true);
    try {
      const res = await fetch("/api/admin/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key, value: newValue }),
      });
      const data = await res.json();
      if (!res.ok) {
        setAddError(data.error ?? "Failed to add setting.");
      } else {
        setSettings((prev) =>
          [...prev, { key: data.key, value: data.value, updatedAt: data.updatedAt }].sort(
            (a, b) => a.key.localeCompare(b.key)
          )
        );
        setNewKey("");
        setNewValue("");
      }
    } catch {
      setAddError("Network error.");
    } finally {
      setAddSaving(false);
    }
  }

  async function saveAgreementText(key: string) {
    setAgreementSaving(key);
    try {
      const res = await fetch("/api/admin/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key, value: agreementValues[key] ?? "" }),
      });
      const data = await res.json();
      if (!res.ok) {
        setAgreementFeedback({ key, ok: false, msg: data.error ?? "Failed" });
      } else {
        setSettings((prev) =>
          prev.some((s) => s.key === key)
            ? prev.map((s) => (s.key === key ? { ...s, value: data.value, updatedAt: data.updatedAt } : s))
            : [...prev, { key: data.key, value: data.value, updatedAt: data.updatedAt }].sort((a, b) => a.key.localeCompare(b.key))
        );
        setAgreementFeedback({ key, ok: true, msg: "Saved" });
      }
    } catch {
      setAgreementFeedback({ key, ok: false, msg: "Network error" });
    } finally {
      setAgreementSaving(null);
      setTimeout(() => setAgreementFeedback(null), 2500);
    }
  }

  async function handleLogoUpload(file: File) {
    setLogoSaving(true);
    setLogoError(null);
    try {
      const formData = new FormData();
      formData.append("file", file);
      const res = await fetch("/api/admin/logo-upload", {
        method: "POST",
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) {
        setLogoError(data.error ?? "Upload failed");
      } else {
        setLogoUrl(data.url);
      }
    } catch {
      setLogoError("Network error");
    } finally {
      setLogoSaving(false);
    }
  }

  async function handleLogoRemove() {
    if (!confirm("Remove the site logo?")) return;
    setLogoSaving(true);
    setLogoError(null);
    try {
      const res = await fetch("/api/admin/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: "site_logo_url", value: "" }),
      });
      if (res.ok) setLogoUrl(null);
    } catch {
      setLogoError("Network error");
    } finally {
      setLogoSaving(false);
    }
  }

  return (
    <div>
      <div className="mb-6">
        <h1 className="text-2xl font-display font-normal text-slate-900 dark:text-slate-100">Site Settings</h1>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          Runtime configuration flags stored in the database — change behavior without a code deploy. Examples: <code className="rounded bg-slate-100 px-1 text-xs text-slate-800 dark:bg-slate-700 dark:text-slate-100">maintenance.mode</code>, <code className="rounded bg-slate-100 px-1 text-xs text-slate-800 dark:bg-slate-700 dark:text-slate-100">banner.message</code>.
        </p>
      </div>

      {checklist.length > 0 && (
        <>
          <InsightPanel insights={setupInsights(checklist)} />
          <div id="setup-checklist">
            <Panel
              title="Setup checklist"
              action={
                <span className="text-xs text-slate-600 dark:text-slate-300">
                  {checklist.filter((c) => c.done).length} of {checklist.length} done
                </span>
              }
            >
              <ul className="divide-y divide-slate-100 dark:divide-slate-700">
                {checklist.map((c) => (
                  <li key={c.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3">
                    <StatusChip tone={c.done ? "ok" : "watch"}>{c.done ? "Done" : "Missing"}</StatusChip>
                    <span className="min-w-0 flex-1 text-sm text-slate-800 dark:text-slate-100">{c.label}</span>
                    {!c.done && <span className="text-xs text-slate-600 dark:text-slate-300">{c.fix}</span>}
                  </li>
                ))}
              </ul>
            </Panel>
          </div>
        </>
      )}

      {/* Branding */}
      <div id="branding" className="mb-8 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-700 dark:bg-slate-800">
        <h2 className="mb-4 text-sm font-semibold text-slate-700 dark:text-slate-200">Branding</h2>
        <div className="flex items-start gap-6">
          <div className="flex h-16 w-32 shrink-0 items-center justify-center rounded-lg border-2 border-dashed border-slate-200 bg-slate-50 dark:border-slate-700 dark:bg-slate-900">
            {logoUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={logoUrl} alt="Site logo" className="max-h-12 max-w-[112px] object-contain" />
            ) : (
              <span className="text-xs text-slate-500 dark:text-slate-400">No logo</span>
            )}
          </div>
          <div className="flex-1">
            <p className="text-sm text-slate-600 dark:text-slate-300">
              Site logo shown in the website header and admin sidebar.
            </p>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">Accepts JPEG, PNG, WebP, or SVG. Max 2 MB.</p>
            {adminRole === "SUPER_ADMIN" ? (
              <div className="mt-3 flex items-center gap-3">
                <label className="cursor-pointer rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700">
                  Choose file
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp,image/svg+xml"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) handleLogoUpload(file);
                    }}
                  />
                </label>
                {logoUrl && (
                  <button
                    onClick={handleLogoRemove}
                    disabled={logoSaving}
                    className="text-xs font-semibold text-red-500 hover:text-red-700 disabled:opacity-50 dark:text-red-300 dark:hover:text-red-300"
                  >
                    Remove
                  </button>
                )}
                {logoSaving && <span className="text-xs text-slate-500 dark:text-slate-400">Uploading…</span>}
                {logoError && <span className="text-xs text-red-500 dark:text-red-300">{logoError}</span>}
              </div>
            ) : (
              <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">Logo upload requires SUPER_ADMIN role.</p>
            )}
          </div>
        </div>
      </div>

      {/* Application agreement content */}
      <div id="agreement-content" className="mb-8 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-700 dark:bg-slate-800">
        <h2 className="mb-1 text-sm font-semibold text-slate-700 dark:text-slate-200">Application Agreement Content</h2>
        <p className="mb-4 text-xs text-slate-500 dark:text-slate-400">
          Shown to applicants on the affiliate, ambassador, and provider apply forms as a &quot;Read full text&quot; disclosure next to the matching agreement checkbox. Leave a field blank to hide its disclosure until filled in.
        </p>
        <div className="space-y-5">
          {AGREEMENT_SETTINGS.map(({ key, label }) => {
            const fb = agreementFeedback?.key === key ? agreementFeedback : null;
            return (
              <div key={key}>
                <label className="mb-1.5 block text-xs font-medium text-slate-500 dark:text-slate-400">{label}</label>
                <textarea
                  value={agreementValues[key] ?? ""}
                  onChange={(e) => setAgreementValues((prev) => ({ ...prev, [key]: e.target.value }))}
                  rows={4}
                  className="w-full resize-none rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 placeholder-slate-400 focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy dark:border-slate-600 dark:text-slate-100 dark:focus:border-sky-400 dark:focus:ring-sky-400"
                />
                <div className="mt-2 flex items-center gap-3">
                  <button
                    onClick={() => saveAgreementText(key)}
                    disabled={agreementSaving === key}
                    className="rounded-lg bg-navy px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-navy-dark disabled:opacity-50 dark:bg-sky-700 dark:hover:bg-sky-800"
                  >
                    {agreementSaving === key ? "Saving…" : "Save"}
                  </button>
                  {fb && <span className={`text-xs ${fb.ok ? "text-green-600 dark:text-green-400" : "text-red-500 dark:text-red-400"}`}>{fb.msg}</span>}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Add new */}
      <div className="mb-8 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-700 dark:bg-slate-800">
        <h2 className="mb-4 text-sm font-semibold text-slate-700 dark:text-slate-200">Add Setting</h2>
        <form onSubmit={addSetting} className="flex flex-wrap items-end gap-3">
          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-500 dark:text-slate-400">
              Key
            </label>
            <input
              type="text"
              value={newKey}
              onChange={(e) => setNewKey(e.target.value)}
              placeholder="site.maintenance"
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 placeholder-slate-400 focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy w-48 dark:border-slate-600 dark:text-slate-100 dark:focus:border-sky-400 dark:focus:ring-sky-400"
            />
          </div>
          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-500 dark:text-slate-400">
              Value
            </label>
            <input
              type="text"
              value={newValue}
              onChange={(e) => setNewValue(e.target.value)}
              placeholder="false"
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 placeholder-slate-400 focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy w-48 dark:border-slate-600 dark:text-slate-100 dark:focus:border-sky-400 dark:focus:ring-sky-400"
            />
          </div>
          <button
            type="submit"
            disabled={addSaving}
            className="rounded-lg bg-navy px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-navy-dark disabled:opacity-50 dark:bg-sky-700 dark:hover:bg-sky-800"
          >
            {addSaving ? "Adding…" : "Add"}
          </button>
          {addError && (
            <p className="w-full text-xs text-red-500 dark:text-red-300">{addError}</p>
          )}
        </form>
      </div>

      {/* Maintenance tasks */}
      <div className="mb-8 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-700 dark:bg-slate-800">
        <h2 className="mb-1 text-sm font-semibold text-slate-700 dark:text-slate-200">Maintenance</h2>
        <p className="mb-4 text-xs text-slate-500 dark:text-slate-400">One-off data migrations. All operations are safe to run more than once.</p>
        <div className="flex flex-wrap items-center gap-4">
          <div>
            <p className="text-sm font-medium text-slate-700 dark:text-slate-200">Morning Boost consent backfill</p>
            <p className="text-xs text-slate-500 dark:text-slate-400">Creates a Contact + MORNING_BOOST consent row for every verified user that doesn&apos;t have one yet.</p>
          </div>
          <button
            onClick={runBackfill}
            disabled={backfilling}
            className="shrink-0 rounded-lg bg-slate-800 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-slate-700 disabled:opacity-50"
          >
            {backfilling ? "Running…" : "Run backfill"}
          </button>
        </div>
        {backfillError && (
          <p className="mt-3 text-xs text-red-500 dark:text-red-300">{backfillError}</p>
        )}
        {backfillResult && (
          <div className="mt-3 rounded-lg bg-green-50 border border-green-200 px-4 py-3 text-xs text-green-800 space-y-0.5 dark:bg-green-950 dark:border-green-900 dark:text-green-200">
            <p>Users processed: {backfillResult.usersProcessed}</p>
            <p>Contacts created: {backfillResult.contactsCreated}</p>
            <p>Contacts linked: {backfillResult.contactsLinked}</p>
            <p>Consent rows created: {backfillResult.consentRowsCreated}</p>
            <p>Skipped: {backfillResult.skipped}</p>
          </div>
        )}
      </div>

      {/* Settings table */}
      {settings.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-10 text-center dark:border-slate-700 dark:bg-slate-800">
          <p className="text-sm text-slate-500 dark:text-slate-400">No settings yet. Add one above.</p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800">
          <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 dark:divide-slate-700">
            <thead className="bg-slate-50 dark:bg-slate-900">
              <tr>
                <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Key
                </th>
                <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Value
                </th>
                <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Updated
                </th>
                <th className="px-4 py-3 text-right text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
              {settings.map((s) => {
                const isDirty =
                  s.key in editing
                    ? editing[s.key] !== s.value
                    : false;
                const currentValue =
                  s.key in editing ? editing[s.key] : s.value;
                const fb =
                  feedback?.key === s.key ? feedback : null;

                return (
                  <tr key={s.key} className="hover:bg-slate-50 dark:hover:bg-slate-700">
                    <td className="px-4 py-3">
                      <code className="text-xs font-mono text-slate-700 dark:text-slate-200">
                        {s.key}
                      </code>
                    </td>
                    <td className="px-4 py-3">
                      <input
                        type="text"
                        value={currentValue}
                        onChange={(e) =>
                          setEditing((prev) => ({
                            ...prev,
                            [s.key]: e.target.value,
                          }))
                        }
                        className="w-full min-w-[200px] rounded-md border border-slate-300 px-2.5 py-1.5 text-sm text-slate-900 focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy dark:border-slate-600 dark:text-slate-100 dark:focus:border-sky-400 dark:focus:ring-sky-400"
                      />
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-500 dark:text-slate-400">
                      {new Date(s.updatedAt).toLocaleDateString()}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="flex items-center justify-end gap-2">
                        {fb && (
                          <span
                            className={`text-xs ${fb.ok ? "text-green-600 dark:text-green-400" : "text-red-500 dark:text-red-400"}`}
                          >
                            {fb.msg}
                          </span>
                        )}
                        <button
                          onClick={() => saveSetting(s.key)}
                          disabled={saving === s.key || !isDirty}
                          className="rounded-md bg-navy px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-navy-dark disabled:opacity-40 dark:bg-sky-700 dark:hover:bg-sky-800"
                        >
                          {saving === s.key ? "Saving…" : "Save"}
                        </button>
                        <button
                          onClick={() => deleteSetting(s.key)}
                          disabled={deleting === s.key}
                          className="rounded-md border border-red-200 px-3 py-1.5 text-xs font-semibold text-red-500 transition-colors hover:bg-red-50 disabled:opacity-40 dark:border-red-900 dark:text-red-300 dark:hover:bg-red-950"
                        >
                          Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </div>
        </div>
      )}
    </div>
  );
};

AdminSettingsPage.getLayout = (page) => <AdminLayout>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps = async (context) => {
  const session = await getServerSession(context.req, context.res, authOptions);
  if (!session || !["ADMIN", "SUPER_ADMIN"].includes(session.user.adminRole)) {
    return { redirect: { destination: `/signin?callbackUrl=${encodeURIComponent(context.resolvedUrl)}`, permanent: false } };
  }

  const settings = await db.setting.findMany({ orderBy: { key: "asc" } });
  const logoSetting = settings.find((s) => s.key === "site_logo_url");

  // Booleans only: never the values themselves.
  let smtpConfigured: boolean | null = null;
  try {
    smtpConfigured = ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS", "SMTP_FROM"].every(
      (k) => !!process.env[k]?.trim(),
    );
  } catch {
    smtpConfigured = null;
  }

  return {
    props: {
      settings: JSON.parse(JSON.stringify(settings)),
      adminRole: session.user.adminRole,
      currentLogoUrl: logoSetting?.value || null,
      smtpConfigured,
    },
  };
};

export default AdminSettingsPage;
