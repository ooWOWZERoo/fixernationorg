import Head from "next/head";
import Link from "next/link";
import { GetServerSideProps } from "next";
import { db } from "@/lib/db";
import { SiteLayout } from "@/components/layout/SiteLayout";
import type { NextPageWithLayout } from "@/types/next";
import {
  AUDIENCE_BADGES,
  AUDIENCE_LABELS,
  RELEASE_NOTE_AUDIENCES,
  formatNoteDate,
  formatNoteMonth,
  type ReleaseNoteAudienceValue,
} from "@/lib/release-notes";

interface NoteCard {
  id: string;
  slug: string;
  title: string;
  summary: string | null;
  audience: ReleaseNoteAudienceValue;
  publishedAt: string;
}

interface Props {
  notes: NoteCard[];
  audience: ReleaseNoteAudienceValue | null;
}

function groupByMonth(notes: NoteCard[]): { month: string; notes: NoteCard[] }[] {
  const groups: { month: string; notes: NoteCard[] }[] = [];
  for (const note of notes) {
    const month = formatNoteMonth(note.publishedAt);
    const last = groups[groups.length - 1];
    if (last && last.month === month) last.notes.push(note);
    else groups.push({ month, notes: [note] });
  }
  return groups;
}

const chipClass = (active: boolean) =>
  `inline-flex items-center rounded-full px-4 py-1.5 text-sm font-bold no-underline transition-colors ${
    active ? "bg-navy text-white" : "border border-navy/15 bg-white text-navy hover:border-navy/35"
  }`;

const ReleaseNotesPage: NextPageWithLayout<Props> = ({ notes, audience }) => {
  const groups = groupByMonth(notes);

  return (
    <>
      <Head>
        <title>Release notes | Fixer Nation</title>
        <meta name="description" content="What we've changed on Fixer Nation, with the newest changes at the top." />
      </Head>

      <section className="px-4 sm:px-6 pb-6 pt-12 lg:px-8 xl:px-10">
        <div className="mx-auto max-w-3xl md:max-w-4xl xl:max-w-5xl 2xl:max-w-6xl">
          <h1 className="text-3xl font-extrabold text-navy lg:text-4xl">Release notes</h1>
          <p className="mt-3 text-base leading-relaxed text-ink-soft">
            A running list of what we&apos;ve changed on Fixer Nation, with the newest changes at the top.
          </p>

          <nav aria-label="Show notes for" className="mt-6">
            <p className="mb-2 text-xs font-extrabold uppercase tracking-wider text-ink-soft">Show notes for</p>
            <div className="flex flex-wrap gap-2">
              <Link href="/release-notes" className={chipClass(audience === null)} aria-current={audience === null ? "page" : undefined}>
                All
              </Link>
              {RELEASE_NOTE_AUDIENCES.map((a) => (
                <Link
                  key={a}
                  href={`/release-notes?audience=${a.toLowerCase()}`}
                  className={chipClass(audience === a)}
                  aria-current={audience === a ? "page" : undefined}
                >
                  {AUDIENCE_LABELS[a]}
                </Link>
              ))}
            </div>
          </nav>
        </div>
      </section>

      <section className="px-4 sm:px-6 pb-20 lg:px-8 xl:px-10">
        <div className="mx-auto max-w-3xl md:max-w-4xl xl:max-w-5xl 2xl:max-w-6xl">
          {notes.length === 0 ? (
            <div className="rounded-2xl border border-navy/10 bg-white p-10 text-center">
              {audience ? (
                <>
                  <p className="text-base font-semibold text-navy">No notes for this group yet.</p>
                  <Link href="/release-notes" className="mt-3 inline-block text-sm font-bold text-navy underline hover:opacity-70">
                    Show all notes
                  </Link>
                </>
              ) : (
                <p className="text-base font-semibold text-navy">
                  No release notes yet. When we ship something new, we&apos;ll write it up here.
                </p>
              )}
            </div>
          ) : (
            <div className="space-y-10">
              {groups.map((group) => (
                <div key={group.month}>
                  <h2 className="mb-4 text-xs font-extrabold uppercase tracking-wider text-amber-dark">{group.month}</h2>
                  <ul className="space-y-4">
                    {group.notes.map((note) => (
                      <li key={note.id}>
                        <Link
                          href={`/release-notes/${note.slug}`}
                          className="block rounded-2xl border border-navy/10 bg-white p-6 no-underline shadow-[0_16px_34px_-26px_rgba(20,40,56,0.35)] transition-all hover:-translate-y-0.5 hover:border-navy/25"
                        >
                          <div className="flex flex-wrap items-center gap-3 text-xs">
                            <span className="rounded-full bg-cream-panel px-2.5 py-0.5 font-bold text-navy">
                              {AUDIENCE_BADGES[note.audience]}
                            </span>
                            <span className="text-ink-soft">{formatNoteDate(note.publishedAt)}</span>
                          </div>
                          <h3 className="mt-3 text-xl font-extrabold leading-snug text-navy">{note.title}</h3>
                          {note.summary && <p className="mt-2 text-sm leading-relaxed text-ink-soft">{note.summary}</p>}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>
    </>
  );
};

ReleaseNotesPage.getLayout = (page) => <SiteLayout>{page}</SiteLayout>;

export const getServerSideProps: GetServerSideProps<Props> = async (context) => {
  const raw = typeof context.query.audience === "string" ? context.query.audience.toUpperCase() : "";
  const audience = (RELEASE_NOTE_AUDIENCES as readonly string[]).includes(raw) ? (raw as ReleaseNoteAudienceValue) : null;

  const notes = await db.releaseNote.findMany({
    where: { publishedAt: { not: null }, ...(audience ? { audience } : {}) },
    orderBy: { publishedAt: "desc" },
    select: { id: true, slug: true, title: true, summary: true, audience: true, publishedAt: true },
  });

  return { props: { notes: JSON.parse(JSON.stringify(notes)), audience } };
};

export default ReleaseNotesPage;
