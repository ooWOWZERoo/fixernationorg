import Link from "next/link";
import { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { AdminLayout } from "@/components/layout/AdminLayout";
import type { NextPageWithLayout } from "@/types/next";
import { InsightPanel, StatStrip } from "@/components/dashboard/parts";
import { contentInsights, contentTiles, summarizeContent, type ContentSummary } from "@/lib/insights/content-admin";
import { AUDIENCE_LABELS, type ReleaseNoteAudienceValue } from "@/lib/release-notes";

interface NoteRow {
  id: string;
  slug: string;
  title: string;
  audience: ReleaseNoteAudienceValue;
  publishedAt: string | null;
  updatedAt: string;
}

interface Props {
  notes: NoteRow[];
  summary: ContentSummary | null;
}

const shortDate = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

const AdminReleaseNotesPage: NextPageWithLayout<Props> = ({ notes, summary }) => {
  return (
    <div>
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-display font-normal text-slate-900 dark:text-slate-100">Release notes</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Write up what changed on the site. Admins can draft and preview; a super admin publishes.
          </p>
        </div>
        <Link
          href="/admin/release-notes/new"
          className="inline-flex items-center gap-2 rounded-lg bg-navy px-4 py-2 text-sm font-semibold text-white no-underline transition-colors hover:bg-navy-dark dark:bg-sky-700 dark:hover:bg-sky-800"
        >
          + New Note
        </Link>
      </div>

      {summary && (
        <>
          <StatStrip
            tiles={contentTiles(summary, {
              basePath: "/admin/release-notes",
              draftsNeedAction: true,
              draftsLabel: "Drafts to publish",
              draftsHint: "waiting for a super admin to publish",
            })}
          />
          <InsightPanel
            insights={contentInsights(summary, {
              basePath: "/admin/release-notes",
              noun: "release note",
              finishVerb: "Publish the oldest or remove it.",
            })}
          />
        </>
      )}

      {notes.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-12 text-center dark:border-slate-700 dark:bg-slate-800">
          <p className="text-sm font-medium text-slate-500 dark:text-slate-400">No release notes yet.</p>
          <Link
            href="/admin/release-notes/new"
            className="mt-4 inline-flex items-center gap-1 rounded-lg bg-navy px-4 py-2 text-sm font-semibold text-white no-underline hover:bg-navy-dark dark:bg-sky-700 dark:hover:bg-sky-800"
          >
            + New Note
          </Link>
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800">
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 dark:divide-slate-700">
              <thead className="bg-slate-50 dark:bg-slate-900">
                <tr>
                  <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Title</th>
                  <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Audience</th>
                  <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Status</th>
                  <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Published</th>
                  <th className="px-4 py-3 text-right text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
                {notes.map((note) => (
                  <tr key={note.id} className="hover:bg-slate-50 dark:hover:bg-slate-700">
                    <td className="px-4 py-3">
                      <p className="text-sm font-medium text-slate-900 dark:text-slate-100">{note.title}</p>
                      <p className="text-xs text-slate-500 dark:text-slate-400">{note.slug}</p>
                    </td>
                    <td className="px-4 py-3 text-sm text-slate-600 dark:text-slate-300">{AUDIENCE_LABELS[note.audience]}</td>
                    <td className="px-4 py-3">
                      {note.publishedAt ? (
                        <span className="inline-flex rounded-full bg-green-100 px-2.5 py-0.5 text-xs font-medium text-green-700 dark:bg-green-900 dark:text-green-400">
                          Published
                        </span>
                      ) : (
                        <span className="inline-flex rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-500 dark:bg-slate-700 dark:text-slate-300">
                          Draft
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-sm text-slate-500 dark:text-slate-400">{note.publishedAt ? shortDate(note.publishedAt) : "Not published"}</td>
                    <td className="whitespace-nowrap px-4 py-3 text-right">
                      <a
                        href={`/release-notes/${note.slug}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mr-4 text-sm font-medium text-slate-500 no-underline hover:text-navy dark:text-slate-400 dark:hover:text-sky-300"
                      >
                        {note.publishedAt ? "View" : "Preview"}
                      </a>
                      <Link
                        href={`/admin/release-notes/${note.id}`}
                        className="text-sm font-medium text-navy no-underline hover:text-navy-dark dark:text-sky-300 dark:hover:text-sky-200"
                      >
                        Edit
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};

AdminReleaseNotesPage.getLayout = (page) => <AdminLayout>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps<Props> = async (context) => {
  const session = await getServerSession(context.req, context.res, authOptions);
  if (!session || !["ADMIN", "SUPER_ADMIN"].includes(session.user.adminRole)) {
    return { redirect: { destination: `/signin?callbackUrl=${encodeURIComponent(context.resolvedUrl)}`, permanent: false } };
  }

  const notes = await db.releaseNote.findMany({
    orderBy: [{ publishedAt: { sort: "desc", nulls: "first" } }, { createdAt: "desc" }],
    select: { id: true, slug: true, title: true, audience: true, publishedAt: true, updatedAt: true },
  });

  let summary: ContentSummary | null = null;
  try {
    summary = summarizeContent(notes);
  } catch {
    summary = null;
  }

  return { props: { notes: JSON.parse(JSON.stringify(notes)), summary } };
};

export default AdminReleaseNotesPage;
