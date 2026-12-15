import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/router";
import {
  RELEASE_BANNER_DISMISS_KEY,
  isReleaseNotesPath,
  shouldShowReleaseBanner,
  type LatestReleaseNote,
} from "@/lib/release-banner";

function readDismissed(): string | null {
  try {
    return window.localStorage.getItem(RELEASE_BANNER_DISMISS_KEY);
  } catch {
    return null;
  }
}

// Client-only: rendered nothing on the server, then shown after the latest
// published note is fetched, so it never affects SSR or caching.
export function ReleaseBanner() {
  const router = useRouter();
  const hidden = isReleaseNotesPath(router.pathname);
  const [noteId, setNoteId] = useState<string | null>(null);

  useEffect(() => {
    if (hidden) return;
    let cancelled = false;
    fetch("/api/public/release-notes/latest")
      .then((r) => (r.ok ? r.json() : null))
      .then((latest: LatestReleaseNote | null) => {
        if (cancelled) return;
        setNoteId(latest && shouldShowReleaseBanner(latest, readDismissed(), new Date()) ? latest.id : null);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [hidden]);

  if (hidden || !noteId) return null;

  const dismiss = () => {
    try {
      window.localStorage.setItem(RELEASE_BANNER_DISMISS_KEY, noteId);
    } catch {
      // Storage blocked: hide for this page view only.
    }
    setNoteId(null);
  };

  return (
    <aside aria-label="New release" className="bg-navy-dark text-white print:hidden">
      <div className="flex items-center justify-center gap-3 px-4 py-2 text-sm">
        <p className="m-0 text-center">
          <span className="font-semibold">New Features Are Released</span>
          <span className="mx-2 text-white/40" aria-hidden="true">·</span>
          <Link href="/release-notes" className="font-bold text-amber underline underline-offset-2 hover:text-white">
            Read the release notes
          </Link>
        </p>
        <button
          type="button"
          onClick={dismiss}
          aria-label="Dismiss this message"
          className="ml-1 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-white/70 transition-colors hover:bg-white/10 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-amber"
        >
          <svg aria-hidden="true" viewBox="0 0 20 20" className="h-4 w-4" fill="currentColor">
            <path d="M5.3 5.3a1 1 0 0 1 1.4 0L10 8.6l3.3-3.3a1 1 0 1 1 1.4 1.4L11.4 10l3.3 3.3a1 1 0 0 1-1.4 1.4L10 11.4l-3.3 3.3a1 1 0 0 1-1.4-1.4L8.6 10 5.3 6.7a1 1 0 0 1 0-1.4z" />
          </svg>
        </button>
      </div>
    </aside>
  );
}
