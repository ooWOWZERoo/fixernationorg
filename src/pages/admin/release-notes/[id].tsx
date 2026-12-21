import { useState } from "react";
import { useRouter } from "next/router";
import Link from "next/link";
import { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { AdminLayout } from "@/components/layout/AdminLayout";
import type { NextPageWithLayout } from "@/types/next";
import {
  ReleaseNoteForm,
  toReleaseNotePayload,
  type ReleaseNoteFormState,
} from "@/components/admin/ReleaseNoteForm";
import { formatNoteDate, type ReleaseNoteAudienceValue } from "@/lib/release-notes";

interface NoteFull {
  id: string;
  slug: string;
  title: string;
  summary: string | null;
  audience: ReleaseNoteAudienceValue;
  whatsNew: string | null;
  whatChanged: string | null;
  whatWeFixed: string | null;
  goodToKnow: string | null;
  whereToFind: string | null;
  videoKey: string | null;
  publishedAt: string | null;
  publishedById: string | null;
}

interface Props {
  note: NoteFull;
  isSuperAdmin: boolean;
}

const toForm = (n: NoteFull): ReleaseNoteFormState => ({
  title: n.title,
  slug: n.slug,
  summary: n.summary ?? "",
  audience: n.audience,
  videoKey: n.videoKey ?? "",
  whatsNew: n.whatsNew ?? "",
  whatChanged: n.whatChanged ?? "",
  whatWeFixed: n.whatWeFixed ?? "",
  goodToKnow: n.goodToKnow ?? "",
  whereToFind: n.whereToFind ?? "",
});

const AdminReleaseNoteEdit: NextPageWithLayout<Props> = ({ note: initial, isSuperAdmin }) => {
  const router = useRouter();
  const [note, setNote] = useState<NoteFull>(initial);
  const [form, setForm] = useState<ReleaseNoteFormState>(toForm(initial));
  const [saving, setSaving] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const published = note.publishedAt !== null;
  const slugLocked = published || note.publishedById !== null;
  const readOnly = published && !isSuperAdmin;

  const applyServerNote = (data: NoteFull) => {
    setNote(data);
    setForm(toForm(data));
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setSaving(true);
    try {
      const payload: Record<string, unknown> = toReleaseNotePayload(form);
      if (slugLocked) delete payload.slug;
      const res = await fetch(`/api/admin/release-notes/${note.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Something went wrong.");
      } else {
        applyServerNote(data);
        setNotice("Saved.");
      }
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  const handlePublish = async (publish: boolean) => {
    const prompt = publish
      ? `Publish "${note.title}"? It will appear on the public release notes page and in the site banner.`
      : `Unpublish "${note.title}"? It will be hidden from the public until it is published again.`;
    if (!confirm(prompt)) return;
    setError(null);
    setNotice(null);
    setPublishing(true);
    try {
      const res = await fetch(`/api/admin/release-notes/${note.id}/publish`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ publish }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Something went wrong.");
      } else {
        applyServerNote(data);
        setNotice(publish ? "Published." : "Unpublished. The note is a draft again.");
      }
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setPublishing(false);
    }
  };

  const handleDelete = async () => {
    if (!confirm(`Delete "${note.title}"? This cannot be undone.`)) return;
    setDeleting(true);
    const res = await fetch(`/api/admin/release-notes/${note.id}`, { method: "DELETE" });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setError(data.error ?? "Could not delete this note.");
      setDeleting(false);
      return;
    }
    await router.push("/admin/release-notes");
  };

  return (
    <div className="mx-auto max-w-3xl">
      <div className="mb-6">
        <Link href="/admin/release-notes" className="text-sm text-slate-500 no-underline hover:text-navy dark:text-slate-400 dark:hover:text-sky-300">
          ← Release notes
        </Link>
        <div className="mt-2 flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-display font-normal text-slate-900 dark:text-slate-100">{initial.title}</h1>
            {published ? (
              <span className="mt-1 inline-flex rounded-full bg-green-100 px-2.5 py-0.5 text-xs font-medium text-green-700 dark:bg-green-900 dark:text-green-400">
                Published {note.publishedAt ? formatNoteDate(note.publishedAt) : ""}
              </span>
            ) : (
              <span className="mt-1 inline-flex rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-500 dark:bg-slate-700 dark:text-slate-300">
                Draft
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <a
              href={`/release-notes/${note.slug}`}
              target="_blank"
              rel="noopener noreferrer"
              className="text-sm font-medium text-navy no-underline hover:text-navy-dark dark:text-sky-300 dark:hover:text-sky-200"
            >
              {published ? "View live" : "Preview draft"} ↗
            </a>
            {isSuperAdmin && (
              <button
                type="button"
                onClick={() => handlePublish(!published)}
                disabled={publishing}
                className={
                  published
                    ? "rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-700"
                    : "rounded-lg bg-green-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-green-800 disabled:opacity-50"
                }
              >
                {publishing ? "Working…" : published ? "Unpublish" : "Publish"}
              </button>
            )}
            {(!published || isSuperAdmin) && (
              <button
                type="button"
                onClick={handleDelete}
                disabled={deleting}
                className="text-sm font-medium text-red-500 hover:text-red-700 disabled:opacity-50 dark:text-red-300 dark:hover:text-red-300"
              >
                {deleting ? "Deleting…" : "Delete"}
              </button>
            )}
          </div>
        </div>
        {!isSuperAdmin && (
          <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
            {published
              ? "This note is published. Only a super admin can change, unpublish, or delete it."
              : "When the draft is ready, ask a super admin to publish it."}
          </p>
        )}
      </div>

      <ReleaseNoteForm
        form={form}
        onChange={setForm}
        slugLocked={slugLocked}
        disabled={readOnly}
        error={error}
        notice={notice}
        saving={saving}
        submitLabel="Save Changes"
        savingLabel="Saving…"
        onSubmit={handleSave}
      />
    </div>
  );
};

AdminReleaseNoteEdit.getLayout = (page) => <AdminLayout>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps<Props> = async (context) => {
  const session = await getServerSession(context.req, context.res, authOptions);
  if (!session || !["ADMIN", "SUPER_ADMIN"].includes(session.user.adminRole)) {
    return { redirect: { destination: `/signin?callbackUrl=${encodeURIComponent(context.resolvedUrl)}`, permanent: false } };
  }

  const { id } = context.params as { id: string };
  const note = await db.releaseNote.findUnique({
    where: { id },
    select: {
      id: true,
      slug: true,
      title: true,
      summary: true,
      audience: true,
      whatsNew: true,
      whatChanged: true,
      whatWeFixed: true,
      goodToKnow: true,
      whereToFind: true,
      videoKey: true,
      publishedAt: true,
      publishedById: true,
    },
  });
  if (!note) return { notFound: true };

  return {
    props: {
      note: JSON.parse(JSON.stringify(note)),
      isSuperAdmin: session.user.adminRole === "SUPER_ADMIN",
    },
  };
};

export default AdminReleaseNoteEdit;
