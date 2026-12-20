// Plain-language summary and filtering for the admin Users list, built only
// from the rows the page already loads. No thresholds are invented: the one
// time window ("last 7 days") is printed on the tile that uses it.

export interface UserListRow {
  email: string;
  adminRole: string;
  createdAt: string;
  emailVerified: string | null;
  hasMembership: boolean;
}

export type UserFilter = "all" | "unverified" | "staff" | "membership" | "recent";

export const USER_FILTERS: UserFilter[] = ["all", "unverified", "staff", "membership", "recent"];

export const RECENT_DAYS = 7;

export function parseUserFilter(value: unknown): UserFilter {
  const v = Array.isArray(value) ? value[0] : value;
  return USER_FILTERS.includes(v as UserFilter) ? (v as UserFilter) : "all";
}

export function isRecent(createdAt: string, nowIso: string): boolean {
  const age = new Date(nowIso).getTime() - new Date(createdAt).getTime();
  return age <= RECENT_DAYS * 24 * 60 * 60 * 1000;
}

export interface UserSummary {
  total: number;
  unverified: number;
  staff: number;
  membership: number;
  recent: number;
}

export function summarizeUsers(users: UserListRow[], nowIso: string): UserSummary {
  const s: UserSummary = { total: users.length, unverified: 0, staff: 0, membership: 0, recent: 0 };
  for (const u of users) {
    if (!u.emailVerified) s.unverified++;
    if (u.adminRole !== "NONE") s.staff++;
    if (u.hasMembership) s.membership++;
    if (isRecent(u.createdAt, nowIso)) s.recent++;
  }
  return s;
}

export function filterUsers<T extends UserListRow & { name: string | null }>(
  users: T[],
  filter: UserFilter,
  query: string,
  nowIso: string
): T[] {
  const q = query.trim().toLowerCase();
  return users.filter((u) => {
    if (filter === "unverified" && u.emailVerified) return false;
    if (filter === "staff" && u.adminRole === "NONE") return false;
    if (filter === "membership" && !u.hasMembership) return false;
    if (filter === "recent" && !isRecent(u.createdAt, nowIso)) return false;
    if (q && !u.email.toLowerCase().includes(q) && !(u.name ?? "").toLowerCase().includes(q)) return false;
    return true;
  });
}

export interface UserNote {
  id: string;
  tone: "watch";
  text: string;
  href: string;
  linkLabel: string;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function userNotes(summary: UserSummary, hiddenTest: number): UserNote[] {
  const out: UserNote[] = [];
  if (summary.unverified > 0) {
    out.push({
      id: "unverified",
      tone: "watch",
      text: `${plural(summary.unverified, "person has", "people have")} not verified an email address yet.`,
      href: "/admin/users?filter=unverified",
      linkLabel: "See who",
    });
  }
  if (hiddenTest > 0) {
    out.push({
      id: "hidden-test",
      tone: "watch",
      text: `${plural(hiddenTest, "test or QA account is", "test or QA accounts are")} hidden from this list.`,
      href: "/admin/users?show=test",
      linkLabel: "Show them",
    });
  }
  return out;
}
