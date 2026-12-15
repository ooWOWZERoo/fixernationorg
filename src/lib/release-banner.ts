// Pure decision logic for the site-wide "new release" banner. Kept free of
// path aliases and TS-only runtime syntax so tests/unit can run it directly
// under Node's built-in type stripping.

export const RELEASE_BANNER_WINDOW_DAYS = 30;
export const RELEASE_BANNER_DISMISS_KEY = "fn_release_banner_dismissed";

const DAY_MS = 24 * 60 * 60 * 1000;

export interface LatestReleaseNote {
  id: string;
  slug: string;
  publishedAt: string | null;
}

export function shouldShowReleaseBanner(
  latest: LatestReleaseNote | null | undefined,
  dismissedId: string | null | undefined,
  now: Date,
): boolean {
  if (!latest || !latest.id || !latest.publishedAt) return false;
  if (dismissedId && dismissedId === latest.id) return false;
  const published = new Date(latest.publishedAt).getTime();
  if (Number.isNaN(published)) return false;
  // A publishedAt slightly in the future (client clock behind the server) is
  // still a fresh release.
  return now.getTime() - published <= RELEASE_BANNER_WINDOW_DAYS * DAY_MS;
}

export function isReleaseNotesPath(pathname: string): boolean {
  return pathname === "/release-notes" || pathname.startsWith("/release-notes/");
}
