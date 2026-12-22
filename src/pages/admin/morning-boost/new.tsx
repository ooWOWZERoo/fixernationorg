import { useState } from "react";
import { useRouter } from "next/router";
import Link from "next/link";
import { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { ImageField } from "@/components/admin/ImageField";
import { VideoField } from "@/components/admin/VideoField";
import { RichTextEditor } from "@/components/admin/RichTextEditor";
import { describeValidationError } from "@/lib/url";
import { localDateToUtcNoonIso } from "@/lib/timeOfDay";
import type { NextPageWithLayout } from "@/types/next";

const toSlug = (title: string) =>
  title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

interface FormState {
  title: string;
  slug: string;
  excerpt: string;
  body: string;
  imageUrl: string;
  videoUrl: string;
  authorName: string;
  publishedAt: string;
}

interface Props {
  sendTemplateId: string | null;
}

const AdminMorningBoostNew: NextPageWithLayout<Props> = ({ sendTemplateId }) => {
  const router = useRouter();
  const [form, setForm] = useState<FormState>({
    title: "",
    slug: "",
    excerpt: "",
    body: "",
    imageUrl: "",
    videoUrl: "",
    authorName: "Anthony J. Placito",
    publishedAt: "",
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleTitleChange = (title: string) => {
    setForm((f) => ({ ...f, title, slug: toSlug(title) }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);

    const publishedAtIso = form.publishedAt ? localDateToUtcNoonIso(form.publishedAt) : null;

    const payload = {
      title: form.title.trim(),
      slug: form.slug.trim(),
      excerpt: form.excerpt.trim() || undefined,
      body: form.body.trim(),
      imageUrl: form.imageUrl.trim() || undefined,
      videoUrl: form.videoUrl.trim() || undefined,
      authorName: form.authorName.trim() || "Anthony J. Placito",
      publishedAt: publishedAtIso,
    };

    try {
      const res = await fetch("/api/admin/morning-boost", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(describeValidationError(data));
        setSaving(false);
        return;
      }
      await router.push(`/admin/morning-boost/${data.id}?created=1`);
    } catch {
      setError("Network error. Please try again.");
      setSaving(false);
    }
  };

  return (
    <div className="mx-auto max-w-3xl">
      <div className="mb-6">
        <Link href="/admin/morning-boost" className="text-sm text-slate-500 no-underline hover:text-navy dark:text-slate-400 dark:hover:text-sky-300">
          ← Morning Boost
        </Link>
        <h1 className="mt-2 text-2xl font-display font-normal text-slate-900 dark:text-slate-100">New Entry</h1>
      </div>

      <form onSubmit={handleSubmit} className="space-y-5 rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-700 dark:bg-slate-800">
        {error && (
          <div className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">{error}</div>
        )}

        <div>
          <label className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-200" htmlFor="title">Title</label>
          <input
            id="title"
            type="text"
            value={form.title}
            onChange={(e) => handleTitleChange(e.target.value)}
            required
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 placeholder-slate-400 focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy dark:border-slate-600 dark:text-slate-100 dark:focus:border-sky-400 dark:focus:ring-sky-400"
          />
        </div>

        <div>
          <label className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-200" htmlFor="slug">Slug</label>
          <input
            id="slug"
            type="text"
            value={form.slug}
            onChange={(e) => setForm((f) => ({ ...f, slug: e.target.value }))}
            required
            pattern="[a-z0-9-]+"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono text-slate-900 placeholder-slate-400 focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy dark:border-slate-600 dark:text-slate-100 dark:focus:border-sky-400 dark:focus:ring-sky-400"
          />
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Lowercase letters, numbers, and hyphens only.</p>
        </div>

        <div>
          <div className="mb-1.5 flex items-center justify-between">
            <label className="block text-sm font-medium text-slate-700 dark:text-slate-200" htmlFor="excerpt">
              Excerpt <span className="font-normal text-slate-500 dark:text-slate-400">(optional)</span>
            </label>
            <button
              type="button"
              onClick={() => {
                const escaped = form.excerpt
                  .replace(/&/g, "&amp;")
                  .replace(/</g, "&lt;")
                  .replace(/>/g, "&gt;");
                setForm((f) => ({ ...f, body: `<p>${escaped}</p>` }));
              }}
              disabled={!form.excerpt.trim()}
              className="text-xs font-medium text-navy hover:underline disabled:pointer-events-none disabled:text-slate-300 dark:text-sky-300"
            >
              Copy excerpt into body
            </button>
          </div>
          <textarea
            id="excerpt"
            value={form.excerpt}
            onChange={(e) => setForm((f) => ({ ...f, excerpt: e.target.value }))}
            rows={2}
            placeholder="One or two lines shown on the index."
            className="w-full resize-none rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 placeholder-slate-400 focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy dark:border-slate-600 dark:text-slate-100 dark:focus:border-sky-400 dark:focus:ring-sky-400"
          />
        </div>

        <div>
          <label className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-200">Body</label>
          <RichTextEditor
            value={form.body}
            onChange={(html) => setForm((f) => ({ ...f, body: html }))}
          />
        </div>

        <ImageField
          value={form.imageUrl}
          onChange={(url) => setForm((f) => ({ ...f, imageUrl: url }))}
        />

        <VideoField
          value={form.videoUrl}
          onChange={(url) => setForm((f) => ({ ...f, videoUrl: url }))}
        />

        <div>
          <label className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-200" htmlFor="authorName">Author Name</label>
          <input
            id="authorName"
            type="text"
            value={form.authorName}
            onChange={(e) => setForm((f) => ({ ...f, authorName: e.target.value }))}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 placeholder-slate-400 focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy dark:border-slate-600 dark:text-slate-100 dark:focus:border-sky-400 dark:focus:ring-sky-400"
          />
        </div>

        <div>
          <label className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-200" htmlFor="publishedAt">
            Publish Date <span className="font-normal text-slate-500 dark:text-slate-400">(leave blank to save as draft)</span>
          </label>
          <input
            id="publishedAt"
            type="date"
            value={form.publishedAt}
            onChange={(e) => setForm((f) => ({ ...f, publishedAt: e.target.value }))}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy dark:border-slate-600 dark:text-slate-100 dark:focus:border-sky-400 dark:focus:ring-sky-400"
          />
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Controls which day this entry is used for — not the send time.
            {sendTemplateId && (
              <>
                {" "}The actual send time is set on the{" "}
                <Link href={`/admin/campaigns/${sendTemplateId}`} className="text-navy hover:underline dark:text-sky-300">Daily Morning Boost campaign</Link>.
              </>
            )}
          </p>
        </div>

        <div className="flex justify-end gap-3 border-t border-slate-100 pt-4 dark:border-slate-700">
          <Link
            href="/admin/morning-boost"
            className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 no-underline hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            Cancel
          </Link>
          <button
            type="submit"
            disabled={saving}
            className="rounded-lg bg-navy px-4 py-2 text-sm font-semibold text-white hover:bg-navy-dark disabled:opacity-50 transition-colors dark:bg-sky-700 dark:hover:bg-sky-800"
          >
            {saving ? "Creating…" : "Create Entry"}
          </button>
        </div>
      </form>
    </div>
  );
};

AdminMorningBoostNew.getLayout = (page) => <AdminLayout>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps = async (context) => {
  const session = await getServerSession(context.req, context.res, authOptions);
  if (!session || !["ADMIN", "SUPER_ADMIN"].includes(session.user.adminRole)) {
    return { redirect: { destination: `/signin?callbackUrl=${encodeURIComponent(context.resolvedUrl)}`, permanent: false } };
  }
  const sendTemplate = await db.campaign.findFirst({
    where: { isRecurring: true, recurrenceSource: "MORNING_BOOST" },
    select: { id: true },
  });
  return { props: { sendTemplateId: sendTemplate?.id ?? null } };
};

export default AdminMorningBoostNew;
