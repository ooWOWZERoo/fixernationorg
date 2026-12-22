import { Fragment, useState } from "react";
import { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { AdminLayout } from "@/components/layout/AdminLayout";
import type { NextPageWithLayout } from "@/types/next";
import { InsightPanel, StatStrip } from "@/components/dashboard/parts";
import { questionInsights, questionTiles, summarizeQuestions } from "@/lib/insights/questions";

type QuestionRow = {
  id: string;
  name: string;
  email: string;
  subject: string | null;
  body: string;
  status: string;
  reply: string | null;
  respondedAt: string | null;
  createdAt: string;
};

interface Props {
  questions: QuestionRow[];
  loadedAt: string;
}

const STATUS_OPTIONS = ["NEW", "IN_REVIEW", "RESPONDED", "CLOSED"] as const;

const STATUS_BADGE: Record<string, string> = {
  NEW: "bg-amber/20 text-amber-dark dark:text-amber-200",
  IN_REVIEW: "bg-blue-100 text-blue-700 dark:bg-blue-900 dark:text-blue-300",
  RESPONDED: "bg-green-100 text-green-700 dark:bg-green-900 dark:text-green-400",
  CLOSED: "bg-slate-100 text-slate-500 dark:bg-slate-700 dark:text-slate-300",
};

const STATUS_LABEL: Record<string, string> = {
  NEW: "New",
  IN_REVIEW: "In Review",
  RESPONDED: "Responded",
  CLOSED: "Closed",
};

const AdminQuestionsPage: NextPageWithLayout<Props> = ({ questions: initial, loadedAt }) => {
  const [questions, setQuestions] = useState(initial);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [replyText, setReplyText] = useState<Record<string, string>>({});
  const [sendingReply, setSendingReply] = useState<string | null>(null);
  const [replySuccess, setReplySuccess] = useState<string | null>(null);

  async function updateStatus(id: string, status: string) {
    setSaving(id);
    try {
      const res = await fetch(`/api/admin/questions/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      if (res.ok) {
        const updated = await res.json();
        setQuestions((prev) =>
          prev.map((q) =>
            q.id === id ? { ...q, status: updated.status, respondedAt: updated.respondedAt } : q
          )
        );
      }
    } finally {
      setSaving(null);
    }
  }

  async function sendReply(q: QuestionRow) {
    const reply = replyText[q.id]?.trim();
    if (!reply) return;
    setSendingReply(q.id);
    try {
      const res = await fetch(`/api/admin/questions/${q.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reply }),
      });
      if (res.ok) {
        const updated = await res.json();
        setQuestions((prev) =>
          prev.map((row) =>
            row.id === q.id
              ? { ...row, status: updated.status, reply: updated.reply, respondedAt: updated.respondedAt }
              : row
          )
        );
        setReplySuccess(q.id);
        setTimeout(() => setReplySuccess(null), 3000);
      }
    } finally {
      setSendingReply(null);
    }
  }

  // Counted from the list on screen, so the cards follow as questions are answered.
  const summary = summarizeQuestions(
    questions.map((q) => ({ status: q.status, createdAt: q.createdAt, respondedAt: q.respondedAt })),
    new Date(loadedAt).getTime()
  );

  return (
    <div>
      <div className="mb-6">
        <h1 className="text-2xl font-display font-normal text-slate-900 dark:text-slate-100">Ask The Fixer</h1>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          {questions.length} submission{questions.length !== 1 ? "s" : ""}.
        </p>
      </div>

      {questions.length > 0 && (
        <>
          <StatStrip tiles={questionTiles(summary)} />
          <InsightPanel insights={questionInsights(summary)} />
        </>
      )}

      {questions.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-12 text-center dark:border-slate-700 dark:bg-slate-800">
          <p className="text-sm font-medium text-slate-500 dark:text-slate-400">No submissions yet.</p>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">Member questions submitted via Ask The Fixer will appear here.</p>
        </div>
      ) : (
        <div id="question-list" className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800">
          <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 dark:divide-slate-700">
            <thead className="bg-slate-50 dark:bg-slate-900">
              <tr>
                <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Name</th>
                <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Email</th>
                <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Subject</th>
                <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Status</th>
                <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Submitted</th>
                <th className="px-4 py-3 text-right text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
              {questions.map((q) => (
                <Fragment key={q.id}>
                  <tr className="hover:bg-slate-50 dark:hover:bg-slate-700">
                    <td className="px-4 py-3 text-sm font-medium text-slate-900 dark:text-slate-100">{q.name}</td>
                    <td className="px-4 py-3 text-sm text-slate-600 dark:text-slate-300">{q.email}</td>
                    <td className="px-4 py-3 text-sm text-slate-600 dark:text-slate-300">
                      {q.subject ? (
                        q.subject.length > 50 ? q.subject.slice(0, 50) + "…" : q.subject
                      ) : (
                        <span className="text-slate-500 dark:text-slate-400">—</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${STATUS_BADGE[q.status] ?? "bg-slate-100 text-slate-500 dark:bg-slate-700 dark:text-slate-300"}`}>
                        {STATUS_LABEL[q.status] ?? q.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-500 dark:text-slate-400">
                      {new Date(q.createdAt).toLocaleDateString()}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="flex items-center justify-end gap-3">
                        <button
                          onClick={() => setExpanded(expanded === q.id ? null : q.id)}
                          className="text-xs font-medium text-navy hover:text-navy-dark dark:text-sky-300 dark:hover:text-sky-200"
                        >
                          {expanded === q.id ? "Hide" : "View"}
                        </button>
                        <select
                          value={q.status}
                          disabled={saving === q.id}
                          onChange={(e) => updateStatus(q.id, e.target.value)}
                          className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs font-medium text-slate-700 focus:border-navy focus:outline-none disabled:opacity-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:focus:border-sky-400"
                        >
                          {STATUS_OPTIONS.map((s) => (
                            <option key={s} value={s}>{STATUS_LABEL[s]}</option>
                          ))}
                        </select>
                      </div>
                    </td>
                  </tr>

                  {expanded === q.id && (
                    <tr className="bg-slate-50 dark:bg-slate-900">
                      <td colSpan={6} className="px-6 py-5">
                        {/* Original question */}
                        <div className="mb-5">
                          <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Question</p>
                          <p className="whitespace-pre-wrap text-sm leading-relaxed text-slate-700 dark:text-slate-200">{q.body}</p>
                        </div>

                        {/* Previous reply (if any) */}
                        {q.reply && (
                          <div className="mb-5 rounded-lg border border-green-200 bg-green-50 p-4 dark:border-green-900 dark:bg-green-950">
                            <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-green-600 dark:text-green-400">Reply sent</p>
                            <p className="whitespace-pre-wrap text-sm leading-relaxed text-slate-700 dark:text-slate-200">{q.reply}</p>
                            {q.respondedAt && (
                              <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
                                Sent {new Date(q.respondedAt).toLocaleString()}
                              </p>
                            )}
                          </div>
                        )}

                        {/* Reply form */}
                        <div>
                          <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                            {q.reply ? "Send a follow-up" : "Reply"} — email will go to {q.email}
                          </p>
                          <textarea
                            rows={5}
                            value={replyText[q.id] ?? ""}
                            onChange={(e) => setReplyText((prev) => ({ ...prev, [q.id]: e.target.value }))}
                            placeholder="Type your reply here..."
                            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-800 placeholder-slate-400 focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-sky-400 dark:focus:ring-sky-400"
                          />
                          <div className="mt-2 flex items-center gap-3">
                            <button
                              onClick={() => sendReply(q)}
                              disabled={sendingReply === q.id || !replyText[q.id]?.trim()}
                              className="rounded-lg bg-navy px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-navy-dark disabled:opacity-40 dark:bg-sky-700 dark:hover:bg-sky-800"
                            >
                              {sendingReply === q.id ? "Sending…" : "Send Reply"}
                            </button>
                            {replySuccess === q.id && (
                              <span className="text-sm font-medium text-green-600 dark:text-green-400">Reply sent.</span>
                            )}
                          </div>
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
          </div>
        </div>
      )}
    </div>
  );
};

AdminQuestionsPage.getLayout = (page) => <AdminLayout>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps = async (context) => {
  const session = await getServerSession(context.req, context.res, authOptions);
  if (!session || !["ADMIN", "SUPER_ADMIN"].includes(session.user.adminRole)) {
    return {
      redirect: {
        destination: `/signin?callbackUrl=${encodeURIComponent(context.resolvedUrl)}`,
        permanent: false,
      },
    };
  }

  const questions = await db.fixerQuestion.findMany({
    orderBy: { createdAt: "desc" },
  });

  return { props: { questions: JSON.parse(JSON.stringify(questions)), loadedAt: new Date().toISOString() } };
};

export default AdminQuestionsPage;
