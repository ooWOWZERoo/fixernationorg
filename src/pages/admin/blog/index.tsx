import Link from "next/link";
import { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { InsightPanel, StatStrip } from "@/components/dashboard/parts";
import { contentInsights, contentTiles, summarizeContent, type ContentSummary } from "@/lib/insights/content-admin";
import type { NextPageWithLayout } from "@/types/next";

interface PostRow {
  id: string;
  slug: string;
  title: string;
  category: string | null;
  publishedAt: string | null;
  createdAt: string;
}

interface Props {
  posts: PostRow[];
  summary: ContentSummary | null;
}

const AdminBlogPage: NextPageWithLayout<Props> = ({ posts, summary }) => {
  return (
    <div>
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-display font-normal text-slate-900 dark:text-slate-100">Insights</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">Manage the posts on the Insights page of the public site.</p>
        </div>
        <Link
          href="/admin/blog/new"
          className="inline-flex items-center gap-2 rounded-lg bg-navy px-4 py-2 text-sm font-semibold text-white no-underline hover:bg-navy/90 transition-colors dark:bg-sky-700 dark:hover:bg-sky-800"
        >
          + New Post
        </Link>
      </div>

      {summary && (
        <>
          <StatStrip tiles={contentTiles(summary, { basePath: "/admin/blog" })} />
          <InsightPanel insights={contentInsights(summary, { basePath: "/admin/blog", noun: "Insights post" })} />
        </>
      )}

      {posts.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-12 text-center dark:border-slate-700 dark:bg-slate-800">
          <p className="text-sm font-medium text-slate-500 dark:text-slate-400">No posts yet.</p>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">Write your first post to get it up here.</p>
          <Link
            href="/admin/blog/new"
            className="mt-4 inline-flex items-center gap-1 rounded-lg bg-navy px-4 py-2 text-sm font-semibold text-white no-underline hover:bg-navy/90 dark:bg-sky-700 dark:hover:bg-sky-800"
          >
            + New Post
          </Link>
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800">
          <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 dark:divide-slate-700">
            <thead className="bg-slate-50 dark:bg-slate-900">
              <tr>
                <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Title</th>
                <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Category</th>
                <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Status</th>
                <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Published</th>
                <th className="px-4 py-3 text-right text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
              {posts.map((post) => (
                <tr key={post.id} className="hover:bg-slate-50 dark:hover:bg-slate-700">
                  <td className="px-4 py-3">
                    <div>
                      <p className="text-sm font-medium text-slate-900 dark:text-slate-100">{post.title}</p>
                      <p className="text-xs text-slate-500 dark:text-slate-400">{post.slug}</p>
                    </div>
                  </td>
                  <td className="px-4 py-3 text-sm text-slate-600 dark:text-slate-300">{post.category ?? "—"}</td>
                  <td className="px-4 py-3">
                    {post.publishedAt ? (
                      <span className="inline-flex rounded-full bg-green-100 px-2.5 py-0.5 text-xs font-medium text-green-700 dark:bg-green-900 dark:text-green-400">
                        Published
                      </span>
                    ) : (
                      <span className="inline-flex rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-500 dark:bg-slate-700 dark:text-slate-300">
                        Draft
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-sm text-slate-500 dark:text-slate-400">
                    {post.publishedAt
                      ? new Date(post.publishedAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })
                      : "—"}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <a
                      href={`/blog/${post.slug}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mr-4 text-sm font-medium text-slate-500 no-underline hover:text-navy dark:text-slate-400 dark:hover:text-sky-300"
                    >
                      {post.publishedAt ? "View" : "Preview"}
                    </a>
                    <Link
                      href={`/admin/blog/${post.id}`}
                      className="text-sm font-medium text-navy no-underline hover:text-navy/80 dark:text-sky-300 dark:hover:text-sky-200"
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

AdminBlogPage.getLayout = (page) => <AdminLayout>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps = async (context) => {
  const session = await getServerSession(context.req, context.res, authOptions);
  if (!session || !["ADMIN", "SUPER_ADMIN"].includes(session.user.adminRole)) {
    return { redirect: { destination: `/signin?callbackUrl=${encodeURIComponent(context.resolvedUrl)}`, permanent: false } };
  }

  const posts = await db.blogPost.findMany({
    orderBy: [{ publishedAt: "desc" }, { createdAt: "desc" }],
    select: { id: true, slug: true, title: true, category: true, publishedAt: true, createdAt: true, updatedAt: true },
  });

  let summary: ContentSummary | null = null;
  try {
    summary = summarizeContent(posts);
  } catch {
    summary = null;
  }

  return { props: { posts: JSON.parse(JSON.stringify(posts)), summary } };
};

export default AdminBlogPage;
