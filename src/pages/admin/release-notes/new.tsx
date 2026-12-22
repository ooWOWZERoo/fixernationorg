import { useState } from "react";
import { useRouter } from "next/router";
import Link from "next/link";
import { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { AdminLayout } from "@/components/layout/AdminLayout";
import type { NextPageWithLayout } from "@/types/next";
import {
  ReleaseNoteForm,
  EMPTY_RELEASE_NOTE_FORM,
  toReleaseNotePayload,
  type ReleaseNoteFormState,
} from "@/components/admin/ReleaseNoteForm";
import { toReleaseNoteSlug } from "@/lib/release-notes";

const AdminReleaseNoteNew: NextPageWithLayout = () => {
  const router = useRouter();
  const [form, setForm] = useState<ReleaseNoteFormState>(EMPTY_RELEASE_NOTE_FORM);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const res = await fetch("/api/admin/release-notes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(toReleaseNotePayload(form)),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Something went wrong.");
        setSaving(false);
        return;
      }
      await router.push(`/admin/release-notes/${data.id}`);
    } catch {
      setError("Network error. Please try again.");
      setSaving(false);
    }
  };

  return (
    <div className="mx-auto max-w-3xl">
      <div className="mb-6">
        <Link href="/admin/release-notes" className="text-sm text-slate-500 no-underline hover:text-navy dark:text-slate-400 dark:hover:text-sky-300">
          ← Release notes
        </Link>
        <h1 className="mt-2 text-2xl font-display font-normal text-slate-900 dark:text-slate-100">New Release Note</h1>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">New notes are saved as drafts.</p>
      </div>

      <ReleaseNoteForm
        form={form}
        onChange={setForm}
        onTitleChange={(title) => setForm((f) => ({ ...f, title, slug: toReleaseNoteSlug(title) }))}
        slugLocked={false}
        error={error}
        saving={saving}
        submitLabel="Create Draft"
        savingLabel="Creating…"
        onSubmit={handleSubmit}
      />
    </div>
  );
};

AdminReleaseNoteNew.getLayout = (page) => <AdminLayout>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps = async (context) => {
  const session = await getServerSession(context.req, context.res, authOptions);
  if (!session || !["ADMIN", "SUPER_ADMIN"].includes(session.user.adminRole)) {
    return { redirect: { destination: `/signin?callbackUrl=${encodeURIComponent(context.resolvedUrl)}`, permanent: false } };
  }
  return { props: {} };
};

export default AdminReleaseNoteNew;
