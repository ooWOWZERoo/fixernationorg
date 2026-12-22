import type { NextPageWithLayout } from "@/types/next"
import type { GetServerSideProps } from "next"
import Link from "next/link"
import { useState } from "react"
import { getServerSession } from "next-auth"
import { authOptions } from "@/lib/auth"
import { db } from "@/lib/db"
import { AdminLayout } from "@/components/layout/AdminLayout"
import { InsightPanel, StatStrip } from "@/components/dashboard/parts"
import {
  enrollmentInsights,
  enrollmentTiles,
  summarizeEnrollment,
  type EnrollmentStatusCounts,
} from "@/lib/insights/enrollment-admin"

type PathwayRow = {
  id: string
  title: string
  slug: string
  summary: string
  estimatedDays: number
  active: boolean
  createdAt: string
  _count: { stages: number; enrollments: number }
}

type Props = { pathways: PathwayRow[]; statusCounts: EnrollmentStatusCounts | null }

type PathwaysDb = {
  growthPathway: {
    findMany: (args?: Record<string, unknown>) => Promise<unknown[]>
  }
}

const AdminPathwaysPage: NextPageWithLayout<Props> = ({ pathways: initial, statusCounts }) => {
  const [pathways, setPathways] = useState(initial)
  const [deactivating, setDeactivating] = useState<string | null>(null)

  async function handleDeactivate(id: string) {
    setDeactivating(id)
    try {
      const res = await fetch(`/api/admin/pathways/${id}`, { method: "DELETE" })
      if (res.ok) {
        setPathways((prev) => prev.map((p) => p.id === id ? { ...p, active: false } : p))
      }
    } finally {
      setDeactivating(null)
    }
  }

  return (
    <div>
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-2xl font-display font-normal text-white">Growth Pathways</h1>
        <Link
          href="/admin/pathways/new"
          className="rounded-lg bg-amber px-4 py-2 text-sm font-semibold text-navy no-underline hover:bg-amber/80"
        >
          New pathway
        </Link>
      </div>

      {statusCounts && (() => {
        const nouns = { one: "pathway", many: "pathways" }
        const summary = summarizeEnrollment(
          pathways.map((x) => ({ id: x.id, title: x.title, active: x.active, enrollments: x._count.enrollments })),
          statusCounts,
        )
        return (
          <>
            <StatStrip tiles={enrollmentTiles(summary, nouns)} />
            <InsightPanel insights={enrollmentInsights(summary, nouns, "/admin/pathways")} />
          </>
        )
      })()}

      <div className="overflow-x-auto rounded-xl bg-white shadow dark:bg-slate-800">
        <table className="min-w-full divide-y divide-slate-200 dark:divide-slate-700">
          <thead className="bg-slate-50 dark:bg-slate-900">
            <tr>
              <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Title</th>
              <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Stages</th>
              <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Days</th>
              <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Enrolled</th>
              <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Status</th>
              <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Created</th>
              <th />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
            {pathways.length === 0 && (
              <tr>
                <td colSpan={7} className="px-4 py-8 text-center text-sm text-slate-500 dark:text-slate-400">
                  No pathways yet. Create one to get started.
                </td>
              </tr>
            )}
            {pathways.map((p) => (
              <tr key={p.id} className="hover:bg-slate-50 dark:hover:bg-slate-700">
                <td className="px-4 py-3">
                  <div className="font-medium text-navy dark:text-sky-300">{p.title}</div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">{p.slug}</div>
                </td>
                <td className="px-4 py-3 text-sm text-slate-600 dark:text-slate-300">{p._count.stages}</td>
                <td className="px-4 py-3 text-sm text-slate-600 dark:text-slate-300">{p.estimatedDays}</td>
                <td className="px-4 py-3 text-sm text-slate-600 dark:text-slate-300">{p._count.enrollments}</td>
                <td className="px-4 py-3">
                  <span
                    className={`inline-block rounded-full px-2 py-0.5 text-xs font-semibold ${
                      p.active ? "bg-green-100 text-green-700 dark:bg-green-900 dark:text-green-400" : "bg-slate-100 text-slate-500 dark:bg-slate-700 dark:text-slate-300"
                    }`}
                  >
                    {p.active ? "Active" : "Inactive"}
                  </span>
                </td>
                <td className="px-4 py-3 text-sm text-slate-500 dark:text-slate-400">
                  {new Date(p.createdAt).toLocaleDateString()}
                </td>
                <td className="px-4 py-3 text-right">
                  <div className="flex items-center justify-end gap-3">
                    {p.active && (
                      <button
                        onClick={() => handleDeactivate(p.id)}
                        disabled={deactivating === p.id}
                        className="text-sm font-semibold text-red-500 hover:text-red-700 disabled:opacity-50 dark:text-red-300 dark:hover:text-red-300"
                      >
                        {deactivating === p.id ? "Deactivating…" : "Deactivate"}
                      </button>
                    )}
                    <Link
                      href={`/admin/pathways/${p.id}`}
                      className="text-sm font-semibold text-navy no-underline hover:text-amber dark:text-sky-300"
                    >
                      Edit
                    </Link>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

AdminPathwaysPage.getLayout = (page) => <AdminLayout>{page}</AdminLayout>

export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  const session = await getServerSession(ctx.req, ctx.res, authOptions)
  if (!session) return { redirect: { destination: "/signin", permanent: false } }
  if (!["ADMIN", "SUPER_ADMIN"].includes(session.user.adminRole ?? ""))
    return { redirect: { destination: "/dashboard", permanent: false } }

  const db_ = db as never as PathwaysDb
  const pathways = await db_.growthPathway.findMany({
    orderBy: { createdAt: "desc" },
    include: { _count: { select: { stages: true, enrollments: true } } },
  })

  // Enrolment counts by status for the summary cards: a failure hides the cards, never the page.
  let statusCounts: EnrollmentStatusCounts | null = null
  try {
    const groups = await db.pathwayEnrollment.groupBy({ by: ["status"], _count: { _all: true } })
    statusCounts = {}
    for (const g of groups) statusCounts[g.status] = g._count._all
  } catch {
    statusCounts = null
  }

  return { props: { pathways: JSON.parse(JSON.stringify(pathways)), statusCounts } }
}

export default AdminPathwaysPage
