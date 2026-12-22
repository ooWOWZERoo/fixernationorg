import { PublicPageHero } from "@/components/layout/PublicPageHero";
import type { NextPageWithLayout } from "@/types/next"
import type { GetServerSideProps } from "next"
import Head from "next/head"
import Link from "next/link"
import { db } from "@/lib/db"
import { SiteLayout } from "@/components/layout/SiteLayout"

type PathwaysDb = {
  growthPathway: {
    findMany: (args?: any) => Promise<any[]>
  }
}

interface PathwayCard {
  id: string
  title: string
  slug: string
  summary: string
  estimatedDays: number
  focusAreaIds: string[]
  stageCount: number
}

interface Props {
  pathways: PathwayCard[]
}

const PathwaysBrowsePage: NextPageWithLayout<Props> = ({ pathways }) => {
  return (
    <>
      <Head><title>Growth Pathways — Fixer Nation</title></Head>
      <div className="mx-auto max-w-5xl xl:max-w-6xl 2xl:max-w-7xl px-4 py-12 sm:px-6 lg:px-8 xl:px-10">
        <PublicPageHero
          label="Growth Pathways"
          title="Find your path forward."
          description="Take manageable steps toward goals that matter to you. You Are the Fixer: build momentum with structured programs, one step at a time."
          contained
        >
          <Link href="/challenges" className="rounded-xl border border-white/50 px-5 py-3 text-sm font-bold text-white no-underline transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-white">Explore Fixer Challenges</Link>
        </PublicPageHero>
        <nav aria-label="Growth programs" className="mb-6 flex flex-wrap gap-2"><Link href="/challenges" aria-current={false ? "page" : undefined} className="bg-white text-navy rounded-lg border border-navy/10 px-4 py-2 text-sm font-bold no-underline">Challenges</Link><Link href="/pathways" aria-current={true ? "page" : undefined} className="bg-forest text-white rounded-lg border border-navy/10 px-4 py-2 text-sm font-bold no-underline">Pathways</Link></nav>

        {pathways.length === 0 ? (
          <div className="rounded-2xl border border-navy/8 bg-white p-12 text-center">
            <p className="text-sm text-ink-soft">No pathways available yet. Check back soon.</p>
          </div>
        ) : (
          <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {pathways.map((pathway) => (
              <Link
                key={pathway.id}
                href={`/pathways/${pathway.slug}`}
                className="group block rounded-2xl border border-navy/8 bg-white p-6 no-underline transition-shadow hover:shadow-md"
              >
                <h2 className="text-lg font-bold text-navy group-hover:text-amber-dark transition-colors">
                  {pathway.title}
                </h2>
                <p className="mt-2 text-sm text-ink-soft line-clamp-3">{pathway.summary}</p>
                <div className="mt-4 flex flex-wrap items-center gap-3 text-xs text-ink-soft">
                  <span className="rounded-full bg-navy/8 px-2.5 py-1 font-medium">
                    {pathway.stageCount} stage{pathway.stageCount !== 1 ? "s" : ""}
                  </span>
                  <span className="rounded-full bg-navy/8 px-2.5 py-1 font-medium">
                    ~{pathway.estimatedDays} days
                  </span>
                </div>
              </Link>
            ))}
          </div>
        )}
      </div>
    </>
  )
}

PathwaysBrowsePage.getLayout = (page) => <SiteLayout>{page}</SiteLayout>

export const getServerSideProps: GetServerSideProps<Props> = async () => {
  const db_ = db as never as PathwaysDb
  const pathways = await db_.growthPathway.findMany({
    where: { active: true },
    orderBy: { createdAt: "asc" },
    include: { _count: { select: { stages: true } } },
  }) as any[]

  return {
    props: {
      pathways: pathways.map((p) => ({
        id: p.id,
        title: p.title,
        slug: p.slug,
        summary: p.summary,
        estimatedDays: p.estimatedDays,
        focusAreaIds: p.focusAreaIds,
        stageCount: p._count.stages,
      })),
    },
  }
}

export default PathwaysBrowsePage
