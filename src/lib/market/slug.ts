// Web addresses for listings and categories. Imports only the shared slug rules.
import { slugProblem } from "./seller-rules";

const MAX = 60;
const trim = (s: string, max: number) => s.slice(0, max).replace(/-+$/, "");

/** Turns a title into a web address that slugProblem accepts. Falls back when the title has too little to use. */
export function slugFromTitle(title: string, fallback: string): string {
  const base = trim(
    title
      .normalize("NFKD")
      .replace(/[\u0300-\u036f'\u2019]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+/, ""),
    MAX,
  );
  if (slugProblem(base) === null) return base;
  return base === "" ? fallback : trim(fallback + "-" + base, MAX);
}

/** base, then base-2, base-3 and so on. Long bases are cut so the number always fits. */
export function firstFreeSlug(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const suffix = "-" + n;
    const candidate = trim(base, MAX - suffix.length) + suffix;
    if (!taken.has(candidate)) return candidate;
  }
}

/** The start every candidate from firstFreeSlug shares, for looking up what is taken. */
export function slugSearchPrefix(base: string): string {
  return trim(base, MAX - 10);
}
