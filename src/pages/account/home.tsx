import type { NextPageWithLayout } from "@/types/next"
import type { GetServerSideProps } from "next"
import Head from "next/head"
import Link from "next/link"
import { db } from "@/lib/db"
import { useRouter } from "next/router"
import { useState, useEffect } from "react"
import { useSession } from "next-auth/react"
import { getServerSession } from "next-auth"
import { authOptions } from "@/lib/auth"
import { SiteLayout } from "@/components/layout/SiteLayout"
import { AccountNav } from "@/components/account/AccountNav"
import { AnimatedNumber } from "@/components/dashboard/AnimatedNumber"
import { NudgeList } from "@/components/dashboard/parts"
import { homeInsights } from "@/lib/home-insights"

interface FeedbackRow {
  id: string
  action: string
  createdAt: string
}

interface RecommendationRow {
  id: string
  category: string
  resourceId: string
  resourceTitle: string
  resourceSlug: string | null
  reason: string | null
  date: string
  feedback: FeedbackRow | null
}

interface TuneUpData {
  isNew: boolean
  hasIncompleteDailyGoal?: boolean
  game?: {
    key: string
    label: string
    emoji: string
    routeSlug: string
    tier: string | null
  }
  globalStreak?: number
}

interface Props {
  firstName: string | null
  boost: { title: string; slug: string; excerpt: string | null } | null
  journey: { planTitle: string | null; completion: number; focusAreas: string[]; reflections: number; activeChallenges: number; activePathways: number; points: number; checkIns: number } | null
}

const TIER_LABELS: Record<string, string> = {
  STARTER: "Starter",
  EXPLORER: "Explorer",
  BUILDER: "Builder",
  CHALLENGER: "Challenger",
  SKILLED: "Skilled",
  ADVANCED: "Advanced",
  CHAMPION: "Champion",
}

const CATEGORY_BADGE: Record<string, { label: string; bg: string; text: string }> = {
  CHALLENGE: { label: "Challenge", bg: "bg-purple-100", text: "text-purple-800" },
  PATHWAY:   { label: "Pathway",   bg: "bg-blue-100",   text: "text-blue-800"   },
  ISSUE:     { label: "Issue",     bg: "bg-orange-100", text: "text-orange-800" },
  CONTENT:   { label: "Read",      bg: "bg-green-100",  text: "text-green-800"  },
}

function getGreeting(): string {
  const hour = new Date().getHours()
  if (hour < 12) return "Good morning"
  if (hour < 17) return "Good afternoon"
  return "Good evening"
}

function resourceHref(rec: RecommendationRow): string {
  switch (rec.category) {
    case "CHALLENGE":
      return rec.resourceSlug ? `/challenges/${rec.resourceSlug}` : "/challenges"
    case "PATHWAY":
      return rec.resourceSlug ? `/pathways/${rec.resourceSlug}` : "/account/pathways"
    case "ISSUE":
      return rec.resourceSlug ? `/issues/${rec.resourceSlug}` : "/issues"
    case "CONTENT":
      return rec.resourceSlug ? `/blog/${rec.resourceSlug}` : "/blog"
    default:
      return "/dashboard"
  }
}

const QUICK_LINKS = [
  { label: "My Plan",       href: "/account/my-plan"    },
  { label: "My Challenges", href: "/account/challenges" },
  { label: "My Pathways",   href: "/account/pathways"   },
  { label: "Daily Check-In",href: "/account/checkin"    },
  { label: "Reflections",   href: "/account/reflections"},
  { label: "My Actions",    href: "/account/actions" },
  { label: "My Progress",   href: "/account/progress" },
  { label: "Issues & Answers", href: "/issues" },
  { label: "Morning Boost", href: "/morning-boost" },
  { label: "FN Network",    href: "/network" },
]

const JourneyCard = ({ title, detail, href, action }: { title: string; detail: string; href: string; action: string }) => <article className="rounded-2xl border border-navy/10 bg-white p-6"><h2 className="font-display text-2xl font-normal text-navy">{title}</h2><p className="mt-3 text-sm leading-relaxed text-ink-soft">{detail}</p><Link className="mt-4 inline-block rounded-lg border border-navy/15 px-4 py-2 text-sm font-bold text-navy no-underline hover:bg-cream-panel" href={href}>{action} →</Link></article>;

const PersonalizedHomePage: NextPageWithLayout<Props> = ({ firstName, boost, journey }) => {
  const router = useRouter()
  const { data: session } = useSession()
  const [rec, setRec] = useState<RecommendationRow | null | undefined>(undefined)
  const [loading, setLoading] = useState(true)
  const [acting, setActing] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [toast, setToast] = useState<string | null>(null)
  const [tuneUp, setTuneUp] = useState<TuneUpData | null | undefined>(undefined)

  const displayName = firstName ?? session?.user?.name?.split(" ")[0] ?? null
  // Worked out after mount: the server's clock is not the member's clock.
  const [greeting, setGreeting] = useState("Welcome back")
  useEffect(() => setGreeting(getGreeting()), [])

  useEffect(() => {
    fetch("/api/account/recommendation/today")
      .then((r) => r.json())
      .then((data) => {
        setRec(data.recommendation ?? null)
        setLoading(false)
      })
      .catch(() => setLoading(false))
  }, [])

  useEffect(() => {
    fetch("/api/account/tune-your-brain/today")
      .then((r) => r.json())
      .then((data) => setTuneUp(data))
      .catch(() => setTuneUp(null))
  }, [])

  async function handleAction(action: "ACTED" | "SKIPPED" | "SAVED") {
    if (!rec) return
    setActing(true)
    try {
      const res = await fetch(`/api/account/recommendation/${rec.id}/feedback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      })
      if (res.ok) {
        const data = await res.json()
        setRec(data.recommendation)
        if (action === "ACTED") showToast("You're on it. 10 points added!")
        if (action === "SAVED") showToast("Saved for later.")
        if (action === "SKIPPED") showToast("Got it. Check back tomorrow.")
      }
    } finally {
      setActing(false)
    }
  }

  async function handleRefresh() {
    setRefreshing(true)
    try {
      const res = await fetch("/api/account/recommendation/refresh", { method: "POST" })
      if (res.ok) {
        const data = await res.json()
        setRec(data.recommendation ?? null)
        showToast("Here's a fresh suggestion.")
      }
    } finally {
      setRefreshing(false)
    }
  }

  function showToast(msg: string) {
    setToast(msg)
    setTimeout(() => setToast(null), 3500)
  }

  const badge = rec ? (CATEGORY_BADGE[rec.category] ?? { label: rec.category, bg: "bg-gray-100", text: "text-gray-700" }) : null
  const action = rec?.feedback?.action ?? null
  const href = rec ? resourceHref(rec) : "#"
  const insights = homeInsights({
    streak: tuneUp && !tuneUp.isNew ? (tuneUp.globalStreak ?? 0) : 0,
    hasIncompleteDailyGoal: !!(tuneUp && !tuneUp.isNew && tuneUp.hasIncompleteDailyGoal),
    tuneUpHref: tuneUp?.game ? `/tune-your-brain/${tuneUp.game.routeSlug}` : "/tune-your-brain",
    savedTitle: rec && action === "SAVED" ? rec.resourceTitle : null,
    savedHref: href,
  })

  if (router.query.view === "journey" && journey) return <>
    <Head><title>My Journey — Fixer Nation</title></Head>
    <section className="mx-auto max-w-6xl px-5 py-8 sm:px-8">
      <p className="text-xs font-bold uppercase tracking-widest text-amber-dark">My Journey</p>
      <h1 className="mt-2 font-display text-4xl font-normal text-navy">Living the Fixer Life™.</h1>
      <p className="mb-5 mt-3 text-sm text-ink-soft sm:text-base">Your journey. Your potential. Your possibilities. Your goals, habits, reflections and progress in one personal space.</p>
      <AccountNav/>
      <div className="grid gap-4 md:grid-cols-2">
        <article className="rounded-2xl bg-forest p-6 text-white">
          <p className="text-xs font-bold uppercase tracking-widest text-amber">Your Fixer Plan</p>
          <h2 className="mt-3 font-display text-3xl font-normal text-white">{journey.planTitle ? journey.completion + "% complete" : "Make your first plan"}</h2>
          <p className="mt-2 text-sm text-white/85">{journey.planTitle ?? "One step at a time. You decide what growth looks like."}</p>
          <div role="progressbar" aria-label="Plan completion" aria-valuenow={journey.completion} aria-valuemin={0} aria-valuemax={100} className="mt-4 h-2 overflow-hidden rounded-full bg-white/20"><span className="block h-full rounded-full bg-amber" style={{width:journey.completion+"%"}}/></div>
          <Link href="/account/my-plan" className="mt-5 inline-block rounded-lg bg-amber px-4 py-2 text-sm font-bold text-navy-dark no-underline">Continue my plan →</Link>
        </article>
        <JourneyCard title="Your focus areas" detail={journey.focusAreas.join(" · ") || "Choose a focus that matters to you."} href="/account/focus" action="Set my focus"/>
        <JourneyCard title="Daily Check-In" detail={journey.checkIns ? journey.checkIns + " recorded check-ins. Make today's moment count." : "Give yourself a moment to notice how you feel."} href="/account/checkin" action="Check in"/>
        <JourneyCard title="My Reflections" detail={journey.reflections + " private journal entries. Make space for your thoughts."} href="/account/reflections" action="Reflect"/>
        <JourneyCard title="Challenges & Pathways" detail={journey.activeChallenges + " active challenges · " + journey.activePathways + " active pathways"} href="/account/challenges" action="Explore my programs"/>
        <JourneyCard title="My Progress" detail={journey.points.toLocaleString("en-US") + " community points. Celebrate the positive steps you are taking."} href="/account/progress" action="See my progress"/>
      </div>
    </section>
  </>;

  return (
    <>
      <Head>
        <title>My Home — Fixer Nation</title>
      </Head>

      {/* Toast */}
      {toast && (
        <div role="status" aria-live="polite" className="fixed bottom-6 left-1/2 z-50 -translate-x-1/2 rounded-xl bg-navy px-5 py-3 text-sm font-semibold text-white shadow-lg">
          {toast}
        </div>
      )}

      <section className="px-4 sm:px-6 py-8 lg:px-8 xl:px-10">
      <div className="mx-auto max-w-3xl md:max-w-4xl xl:max-w-5xl 2xl:max-w-6xl">
        <AccountNav />

        <div className="mt-8">
          {/* Greeting */}
          <p className="mb-2 text-xs font-bold uppercase tracking-widest text-amber-dark">Living the Fixer Life™</p>
          <h1 className="text-3xl font-display font-normal text-navy sm:text-4xl">
            {greeting}{displayName ? `, ${displayName}` : ""}.
          </h1>
          <p className="mt-2 text-sm text-ink-soft">Today is another opportunity to grow. What will you do for yourself today?</p>
          <div className="mt-4 flex flex-wrap items-baseline gap-x-5 gap-y-1 rounded-xl bg-forest px-5 py-4 text-white"><strong className="font-display text-2xl font-normal">You Are the Fixer.</strong><span className="text-sm text-white/85">Believe in yourself. Make today count.</span></div>

          <section aria-label="Daily positivity and reflection" className="mt-5 grid gap-4 sm:grid-cols-2">
            <Link href={boost ? `/morning-boost/${boost.slug}` : "/morning-boost"} className="group rounded-2xl bg-forest p-6 text-white no-underline transition hover:bg-[#34574c] hover:text-white">
              <p className="text-xs font-bold uppercase tracking-wider text-amber">Today&apos;s Morning Boost</p>
              <p className="mt-2 font-display text-2xl font-normal text-white">{boost?.title ?? "Start every day with a Fixer mindset."}</p>
              <p className="mt-2 text-sm leading-relaxed text-white/85">{boost?.excerpt ?? "Take a moment to nourish your mind."}</p>
              <span className="mt-4 inline-block rounded-lg bg-amber px-3 py-2 text-sm font-bold text-navy-dark">Read today&apos;s boost →</span>
            </Link>
            <Link href="/account/checkin" className="group rounded-2xl border border-navy/10 bg-white p-5 no-underline transition hover:border-amber-dark hover:bg-cream-panel">
              <p className="text-xs font-bold uppercase tracking-wider text-amber-dark">My Journey</p>
              <p className="mt-2 font-display text-2xl font-normal text-navy">Daily Check-In</p>
              <p className="mt-1 text-sm leading-relaxed text-ink-soft">Make space for how you feel today.</p>
              <span className="mt-3 inline-block text-sm font-bold text-navy">Check in →</span>
            </Link>
          </section>

          {/* One Thing Today card */}
          <div className="mt-6 rounded-2xl bg-gradient-to-br from-navy-dark via-navy to-[#34574c] p-6 text-white shadow-[0_16px_34px_-22px_rgba(20,40,56,0.5)] sm:p-8" aria-busy={loading}>
            <p className="mb-4 text-xs font-bold uppercase tracking-widest text-amber">
              One thing today
            </p>

            {loading ? (
              <div className="space-y-3">
                <div className="h-4 w-24 rounded bg-white/15 motion-safe:animate-pulse" />
                <div className="h-6 w-3/4 rounded bg-white/15 motion-safe:animate-pulse" />
                <div className="h-4 w-1/2 rounded bg-white/15 motion-safe:animate-pulse" />
              </div>
            ) : !rec ? (
              <div className="text-center py-4">
                <p className="text-sm text-slate-200">
                  No recommendation yet. Try setting your{" "}
                  <Link href="/account/focus" className="font-semibold text-white underline underline-offset-2 hover:text-amber">
                    focus areas
                  </Link>{" "}
                  or joining a{" "}
                  <Link href="/challenges" className="font-semibold text-white underline underline-offset-2 hover:text-amber">
                    challenge
                  </Link>
                  .
                </p>
              </div>
            ) : (
              <>
                {badge && (
                  <span className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-semibold ${badge.bg} ${badge.text} mb-3`}>
                    {badge.label}
                  </span>
                )}

                <h2 className="text-xl font-extrabold text-white sm:text-2xl leading-snug">
                  {rec.resourceTitle}
                </h2>

                {rec.reason && (
                  <p className="mt-2 text-sm text-slate-200">{rec.reason}</p>
                )}

                <div className="mt-6">
                  {action === "ACTED" ? (
                    <div className="flex flex-wrap items-center gap-4">
                      <span className="inline-flex items-center gap-1.5 rounded-xl bg-green-100 px-4 py-2 text-sm font-bold text-green-800">
                        You&apos;re on it! ✓
                      </span>
                      <Link
                        href={href}
                        className="text-sm font-semibold text-white underline underline-offset-2 hover:text-amber"
                      >
                        Go there now →
                      </Link>
                    </div>
                  ) : action === "SAVED" ? (
                    <div className="flex flex-wrap items-center gap-4">
                      <span className="inline-flex items-center gap-1.5 rounded-xl bg-blue-100 px-4 py-2 text-sm font-bold text-blue-800">
                        Saved ✓
                      </span>
                      <button
                        onClick={() => handleAction("SKIPPED")}
                        disabled={acting}
                        className="text-sm text-slate-200 underline underline-offset-2 hover:text-white disabled:opacity-50"
                      >
                        Not for me
                      </button>
                    </div>
                  ) : action === "SKIPPED" ? (
                    <p className="text-sm font-semibold text-slate-200">
                      Got it. Check back tomorrow.
                    </p>
                  ) : (
                    <div className="flex flex-wrap gap-3">
                      <button
                        onClick={() => handleAction("ACTED")}
                        disabled={acting}
                        className="rounded-xl bg-amber px-5 py-2.5 text-sm font-bold text-navy-dark transition hover:bg-amber-dark disabled:opacity-50"
                      >
                        Let&apos;s do it →
                      </button>
                      <button
                        onClick={() => handleAction("SAVED")}
                        disabled={acting}
                        className="rounded-xl border border-white/30 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-white/10 disabled:opacity-50"
                      >
                        Save for later
                      </button>
                      <button
                        onClick={() => handleAction("SKIPPED")}
                        disabled={acting}
                        className="rounded-xl border border-white/30 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-white/10 disabled:opacity-50"
                      >
                        Not for me
                      </button>
                    </div>
                  )}
                </div>

                <div className="mt-4">
                  <button
                    onClick={handleRefresh}
                    disabled={refreshing || acting}
                    className="text-xs text-slate-200 underline underline-offset-2 hover:text-white disabled:opacity-50"
                  >
                    {refreshing ? "Finding something new…" : "Get a different suggestion"}
                  </button>
                </div>
              </>
            )}
          </div>

          <NudgeList items={insights} />

          {/* Today's Tune-Up card -- independent of the "One thing today" slot above, never fed by it */}
          <div className="mt-6 rounded-2xl border border-navy/10 bg-white p-6 sm:p-8">
            <p className="mb-4 text-xs font-bold uppercase tracking-widest text-navy">
              Today&apos;s Tune-Up
            </p>

            {tuneUp === undefined ? (
              <div className="space-y-3">
                <div className="h-4 w-24 rounded bg-navy/8 motion-safe:animate-pulse" />
                <div className="h-6 w-3/4 rounded bg-navy/8 motion-safe:animate-pulse" />
              </div>
            ) : !tuneUp || tuneUp.isNew ? (
              <>
                <h2 className="text-xl font-extrabold text-navy sm:text-2xl leading-snug">
                  Brain Builder
                </h2>
                <p className="mt-2 text-sm text-ink-soft">
                  Small games. Positive habits. A stronger you.
                </p>
                <div className="mt-6">
                  <Link
                    href="/tune-your-brain"
                    className="inline-flex rounded-xl bg-amber px-5 py-2.5 text-sm font-bold text-navy-dark no-underline transition hover:bg-amber-dark"
                  >
                    Play Today&apos;s Challenge →
                  </Link>
                </div>
              </>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-3">
                  <span className="text-xl" aria-hidden="true">{tuneUp.game?.emoji}</span>
                  <h2 className="text-xl font-extrabold text-navy sm:text-2xl leading-snug">
                    {tuneUp.game?.label}
                  </h2>
                </div>

                <div className="mt-2 flex flex-wrap items-center gap-3 text-xs font-semibold text-ink-soft">
                  {!!tuneUp.globalStreak && tuneUp.globalStreak > 1 && (
                    <span>
                      <span aria-hidden="true">🔥 </span>
                      <AnimatedNumber value={tuneUp.globalStreak} />-day streak
                    </span>
                  )}
                  {tuneUp.game?.tier && (
                    <span className="rounded-full bg-navy/6 px-2.5 py-0.5 text-navy">
                      {TIER_LABELS[tuneUp.game.tier] ?? tuneUp.game.tier}
                    </span>
                  )}
                </div>

                {tuneUp.hasIncompleteDailyGoal && (
                  <p className="mt-3 text-sm text-ink-soft">
                    You still have today&apos;s Brain Builder goal to complete.
                  </p>
                )}

                <div className="mt-6">
                  <Link
                    href={`/tune-your-brain/${tuneUp.game?.routeSlug}`}
                    className="inline-flex rounded-xl bg-amber px-5 py-2.5 text-sm font-bold text-navy-dark no-underline transition hover:bg-amber-dark"
                  >
                    {tuneUp.hasIncompleteDailyGoal ? "Play Today's Challenge →" : "Continue Playing →"}
                  </Link>
                </div>
              </>
            )}
          </div>

          {/* Quick links */}
          <div className="mt-6">
            <p className="mb-3 text-xs font-bold uppercase tracking-widest text-ink-soft">Jump to</p>
            <div className="flex flex-wrap gap-2">
              {QUICK_LINKS.map((link) => (
                <Link
                  key={link.href}
                  href={link.href}
                  className="rounded-xl border border-navy/12 bg-white px-4 py-2 text-sm font-semibold text-navy no-underline transition hover:bg-cream-panel"
                >
                  {link.label}
                </Link>
              ))}
            </div>
          </div>
        </div>
      </div>
      </section>
    </>
  )
}

PersonalizedHomePage.getLayout = (page) => <SiteLayout>{page}</SiteLayout>

export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  const session = await getServerSession(ctx.req, ctx.res, authOptions)
  if (!session) return { redirect: { destination: `/signin?callbackUrl=${encodeURIComponent(ctx.resolvedUrl)}`, permanent: false } }

  const memberRoles = ["MEMBER", "PROVIDER", "AMBASSADOR"]
  if (!memberRoles.includes(session.user.role)) {
    return { redirect: { destination: "/join", permanent: false } }
  }

  const firstName = session.user.name ? session.user.name.split(" ")[0] : null

  const tomorrow = new Date(); tomorrow.setUTCHours(24,0,0,0)
  const id = session.user.id
  const boost = await db.morningBoost.findFirst({where:{publishedAt:{not:null,lt:tomorrow}},orderBy:{publishedAt:"desc"},select:{title:true,slug:true,excerpt:true}})
  let journey: Props["journey"] = null
  if (ctx.query.view === "journey") {
    const [plan, focus, reflections, activeChallenges, activePathways, points, checkIns] = await Promise.all([
      db.fixerPlan.findFirst({where:{userId:id,status:"ACTIVE"},orderBy:{createdAt:"desc"},select:{title:true,items:{select:{status:true}}}}),
      db.memberFocusArea.findMany({where:{userId:id},select:{focusArea:{select:{name:true}}}}),
      db.reflectionEntry.count({where:{userId:id}}), db.challengeEnrollment.count({where:{userId:id,status:"ACTIVE"}}),
      db.pathwayEnrollment.count({where:{userId:id,status:"ACTIVE"}}), db.loyaltyPoint.aggregate({where:{userId:id},_sum:{points:true}}),
      db.dailyCheckIn.count({where:{userId:id}})
    ])
    journey = {planTitle:plan?.title ?? null,completion:plan?.items.length ? Math.round(plan.items.filter(i=>i.status==="COMPLETED").length / plan.items.length * 100) : 0,focusAreas:focus.map(f=>f.focusArea.name),reflections,activeChallenges,activePathways,points:points._sum.points ?? 0,checkIns}
  }
  return { props: { firstName, boost, journey } }
}

export default PersonalizedHomePage
