import type { NextPageWithLayout } from "@/types/next"
import type { GetServerSideProps } from "next"
import { useState } from "react"
import { useRouter } from "next/router"
import Link from "next/link"
import { getServerSession } from "next-auth"
import { authOptions } from "@/lib/auth"
import { AdminLayout } from "@/components/layout/AdminLayout"

interface Props {}

const NewChallengePage: NextPageWithLayout<Props> = () => {
  const router = useRouter()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [form, setForm] = useState({
    title: "",
    description: "",
    summary: "",
    durationDays: 30,
    active: true,
    startMode: "EVERGREEN" as "EVERGREEN" | "SCHEDULED",
    loyaltyPoints: 0,
    enrollmentLimit: "" as string | number,
    focusAreaIds: [] as string[],
  })

  function set(field: string, value: unknown) {
    setForm((prev) => ({ ...prev, [field]: value }))
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setSaving(true)
    setError(null)
    try {
      const res = await fetch("/api/admin/challenges", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...form,
          enrollmentLimit: form.enrollmentLimit !== "" ? Number(form.enrollmentLimit) : undefined,
        }),
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data.error?.message ?? data.error ?? "Something went wrong.")
        return
      }
      router.push(`/admin/challenges/${data.id}`)
    } catch {
      setError("Network error. Please try again.")
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="mx-auto max-w-3xl">
      <div className="mb-6 flex items-center gap-3">
        <Link href="/admin/challenges" className="text-sm text-ink-soft hover:text-navy no-underline dark:text-slate-300 dark:hover:text-sky-300">
          ← Challenges
        </Link>
        <span className="text-ink-soft dark:text-slate-300 dark:text-slate-400">/</span>
        <span className="text-sm font-semibold text-navy dark:text-sky-300">New challenge</span>
      </div>

      <h1 className="mb-6 text-2xl font-display font-normal text-navy dark:text-sky-300">New Fixer Challenge</h1>

      <form onSubmit={handleSubmit} className="space-y-5">
        <div className="rounded-2xl border border-navy/8 bg-white p-6 space-y-5 dark:border-slate-700 dark:bg-slate-800">
          <div>
            <label className="mb-1.5 block text-sm font-semibold text-navy dark:text-sky-300">Title</label>
            <input
              type="text"
              value={form.title}
              onChange={(e) => set("title", e.target.value)}
              required
              placeholder="e.g. 30-Day Business Foundations Challenge"
              className="w-full rounded-xl border border-navy/15 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-navy/30 dark:border-slate-700 dark:focus:ring-sky-400/40"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-sm font-semibold text-navy dark:text-sky-300">
              Summary <span className="font-normal text-ink-soft dark:text-slate-300">(shown on challenge cards)</span>
            </label>
            <input
              type="text"
              value={form.summary}
              onChange={(e) => set("summary", e.target.value)}
              required
              placeholder="A short description of what members will accomplish."
              className="w-full rounded-xl border border-navy/15 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-navy/30 dark:border-slate-700 dark:focus:ring-sky-400/40"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-sm font-semibold text-navy dark:text-sky-300">Description</label>
            <textarea
              value={form.description}
              onChange={(e) => set("description", e.target.value)}
              required
              rows={5}
              placeholder="Full description of this challenge — what members will do, learn, and achieve."
              className="w-full rounded-xl border border-navy/15 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-navy/30 dark:border-slate-700 dark:focus:ring-sky-400/40"
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="mb-1.5 block text-sm font-semibold text-navy dark:text-sky-300">Duration (days)</label>
              <input
                type="number"
                value={form.durationDays}
                onChange={(e) => set("durationDays", parseInt(e.target.value, 10) || 30)}
                min={1}
                className="w-full rounded-xl border border-navy/15 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-navy/30 dark:border-slate-700 dark:focus:ring-sky-400/40"
              />
            </div>
            <div>
              <label className="mb-1.5 block text-sm font-semibold text-navy dark:text-sky-300">Loyalty points on completion</label>
              <input
                type="number"
                value={form.loyaltyPoints}
                onChange={(e) => set("loyaltyPoints", parseInt(e.target.value, 10) || 0)}
                min={0}
                className="w-full rounded-xl border border-navy/15 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-navy/30 dark:border-slate-700 dark:focus:ring-sky-400/40"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="mb-1.5 block text-sm font-semibold text-navy dark:text-sky-300">Start mode</label>
              <select
                value={form.startMode}
                onChange={(e) => set("startMode", e.target.value)}
                className="w-full rounded-xl border border-navy/15 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-navy/30 dark:border-slate-700 dark:focus:ring-sky-400/40"
              >
                <option value="EVERGREEN">Evergreen (join any time)</option>
                <option value="SCHEDULED">Scheduled (fixed start date)</option>
              </select>
            </div>
            <div>
              <label className="mb-1.5 block text-sm font-semibold text-navy dark:text-sky-300">
                Enrollment limit <span className="font-normal text-ink-soft dark:text-slate-300">(optional)</span>
              </label>
              <input
                type="number"
                value={form.enrollmentLimit}
                onChange={(e) => set("enrollmentLimit", e.target.value)}
                min={1}
                placeholder="No limit"
                className="w-full rounded-xl border border-navy/15 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-navy/30 dark:border-slate-700 dark:focus:ring-sky-400/40"
              />
            </div>
          </div>

          <div className="flex items-center gap-3">
            <input
              type="checkbox"
              id="active"
              checked={form.active}
              onChange={(e) => set("active", e.target.checked)}
              className="h-4 w-4 rounded border-navy/30 accent-navy dark:border-slate-700"
            />
            <label htmlFor="active" className="text-sm font-medium text-navy dark:text-sky-300">
              Active (visible to members)
            </label>
          </div>
        </div>

        {error && (
          <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300">
            {error}
          </div>
        )}

        <div className="flex gap-3">
          <button
            type="submit"
            disabled={saving}
            className="rounded-xl bg-amber px-5 py-2.5 text-sm font-bold text-navy-dark hover:bg-amber-dark disabled:opacity-50"
          >
            {saving ? "Creating…" : "Create challenge"}
          </button>
          <Link
            href="/admin/challenges"
            className="rounded-xl border border-navy/15 px-5 py-2.5 text-sm font-semibold text-ink-soft no-underline hover:bg-cream-panel dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-700"
          >
            Cancel
          </Link>
        </div>
      </form>
    </div>
  )
}

NewChallengePage.getLayout = (page) => <AdminLayout>{page}</AdminLayout>

export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  const session = await getServerSession(ctx.req, ctx.res, authOptions)
  if (!session) return { redirect: { destination: "/signin", permanent: false } }
  if (!["ADMIN", "SUPER_ADMIN"].includes(session.user.adminRole ?? ""))
    return { redirect: { destination: "/dashboard", permanent: false } }
  return { props: {} }
}

export default NewChallengePage
