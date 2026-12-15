import Head from "next/head";
import Link from "next/link";
import { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { ADMIN_ROLES } from "@/lib/access";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { ReleaseNoteText } from "@/components/release/ReleaseNoteText";
import type { NextPageWithLayout } from "@/types/next";
import { HOWTO_VIDEOS } from "@/lib/howto-videos";
import {
  AUDIENCE_BADGES,
  RELEASE_NOTE_SECTIONS,
  formatNoteDate,
  type ReleaseNoteAudienceValue,
  type ReleaseNoteSectionKey,
} from "@/lib/release-notes";

type NoteFull = {
  id: string;
  slug: string;
  title: string;
  summary: string | null;
  audience: ReleaseNoteAudienceValue;
  videoKey: string | null;
  publishedAt: string | null;
} & Record<ReleaseNoteSectionKey, string | null>;

interface Props {
  note: NoteFull;
  // True when an admin is viewing an unpublished draft.
  preview: boolean;
  video: { title: string; src: string } | null;
}

const ReleaseNotePage: NextPageWithLayout<Props> = ({ note, preview, video }) => {
  const sections = RELEASE_NOTE_SECTIONS.filter((s) => (note[s.key] ?? "").trim() !== "");

  return (
    <>
      <Head>
        <title>{`${note.title} | Fixer Nation release notes`}</title>
        <meta name="description" content={note.summary ?? `${note.title}. Fixer Nation release notes.`} />
        {preview && <meta name="robots" content="noindex, nofollow" />}
      </Head>

      {preview && (
        <div className="bg-amber px-6 py-2.5 text-center text-sm font-bold text-navy-dark">
          Draft preview. This note isn&apos;t published yet, and only admins can see it.
        </div>
      )}

      <div className="px-6 pt-8 lg:px-8">
        <div className="mx-auto max-w-3xl">
          <Link
            href="/release-notes"
            className="inline-flex items-center gap-1.5 text-sm font-bold text-navy no-underline hover:opacity-70"
          >
            ← All release notes
          </Link>
        </div>
      </div>

      <article className="px-6 pb-20 pt-8 lg:px-8">
        <div className="mx-auto max-w-3xl">
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <span className="rounded-full bg-cream-panel px-2.5 py-0.5 font-bold text-navy">{AUDIENCE_BADGES[note.audience]}</span>
            <span className="text-ink-soft">{note.publishedAt ? formatNoteDate(note.publishedAt) : "Draft"}</span>
          </div>
          <h1 className="mt-3 text-3xl font-extrabold leading-snug text-navy lg:text-4xl">{note.title}</h1>
          {note.summary && <p className="mt-4 text-lg leading-relaxed text-ink-soft">{note.summary}</p>}

          <div className="mt-10 space-y-9">
            {sections.map((section) => (
              <section key={section.key}>
                <h2 className="mb-3 text-lg font-extrabold text-navy">{section.label}</h2>
                <ReleaseNoteText text={note[section.key]} />
              </section>
            ))}

            {video && (
              <section>
                <h2 className="mb-3 text-lg font-extrabold text-navy">How-to video</h2>
                <a
                  href={video.src}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-base font-bold text-navy underline hover:opacity-70"
                >
                  Watch &quot;{video.title}&quot;
                </a>
              </section>
            )}
          </div>
        </div>
      </article>
    </>
  );
};

ReleaseNotePage.getLayout = (page) => <SiteLayout>{page}</SiteLayout>;

export const getServerSideProps: GetServerSideProps<Props> = async (context) => {
  const slug = context.params?.slug as string;

  const note = await db.releaseNote.findUnique({
    where: { slug },
    select: {
      id: true,
      slug: true,
      title: true,
      summary: true,
      audience: true,
      whatsNew: true,
      whatChanged: true,
      whatWeFixed: true,
      goodToKnow: true,
      whereToFind: true,
      videoKey: true,
      publishedAt: true,
    },
  });

  const session = await getServerSession(context.req, context.res, authOptions);
  const isAdmin = !!session && ADMIN_ROLES.includes(session.user.adminRole as (typeof ADMIN_ROLES)[number]);

  // Unpublished drafts are visible to admins only (checked server-side).
  if (!note || (!note.publishedAt && !isAdmin)) {
    return { notFound: true };
  }
  const preview = !note.publishedAt;

  const entry = note.videoKey ? HOWTO_VIDEOS[note.videoKey] : undefined;
  const video = entry ? { title: entry.title, src: entry.src } : null;

  return { props: { note: JSON.parse(JSON.stringify(note)), preview, video } };
};

export default ReleaseNotePage;
