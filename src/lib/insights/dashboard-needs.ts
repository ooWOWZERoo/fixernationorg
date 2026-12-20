// "Needs you" inbox for the admin dashboard. Pure: counts in, rows out.
// Rows with a count of zero are left out, so an empty list means all clear.
// No imports on purpose, so the unit test can load this file directly.

export interface NeedsCounts {
  pastDueMemberships: number;
  pendingTerritoryRequests: number;
  unreadContactMessages: number;
  newQuestions: number;
  pendingGroupRequests: number;
  failedEnrollments: number;
  draftReleaseNotes: number;
}

export const EMPTY_NEEDS: NeedsCounts = {
  pastDueMemberships: 0,
  pendingTerritoryRequests: 0,
  unreadContactMessages: 0,
  newQuestions: 0,
  pendingGroupRequests: 0,
  failedEnrollments: 0,
  draftReleaseNotes: 0,
};

// How far back a failed automation enrollment still counts as waiting on you.
export const FAILED_ENROLLMENT_DAYS = 14;

export interface NeedRow {
  id: string;
  count: number;
  text: string;
  tone: "action" | "watch";
  href: string;
  linkLabel: string;
}

function noun(n: number, one: string, many: string): string {
  return n === 1 ? one : many;
}

export function needsYouRows(c: NeedsCounts): NeedRow[] {
  const rows: NeedRow[] = [];
  const add = (row: NeedRow) => {
    if (row.count > 0) rows.push(row);
  };

  add({
    id: "past-due",
    count: c.pastDueMemberships,
    text: noun(c.pastDueMemberships, "past-due membership", "past-due memberships"),
    tone: "action",
    href: "/admin/memberships?status=PAST_DUE",
    linkLabel: "Show past due",
  });
  add({
    id: "territory-requests",
    count: c.pendingTerritoryRequests,
    text: noun(c.pendingTerritoryRequests, "territory request to review", "territory requests to review"),
    tone: "watch",
    href: "/admin/territory-requests",
    linkLabel: "Review requests",
  });
  add({
    id: "contact-messages",
    count: c.unreadContactMessages,
    text: noun(c.unreadContactMessages, "unread contact message", "unread contact messages"),
    tone: "watch",
    href: "/admin/contact",
    linkLabel: "Open messages",
  });
  add({
    id: "questions",
    count: c.newQuestions,
    text: noun(c.newQuestions, "new Ask the Fixer question", "new Ask the Fixer questions"),
    tone: "watch",
    href: "/admin/questions",
    linkLabel: "Open questions",
  });
  add({
    id: "group-requests",
    count: c.pendingGroupRequests,
    text: noun(c.pendingGroupRequests, "group join request to review", "group join requests to review"),
    tone: "watch",
    href: "/admin/groups",
    linkLabel: "Open groups",
  });
  add({
    id: "failed-enrollments",
    count: c.failedEnrollments,
    text: `${noun(c.failedEnrollments, "automation enrollment", "automation enrollments")} failed in the last ${FAILED_ENROLLMENT_DAYS} days`,
    tone: "action",
    href: "/admin/automations",
    linkLabel: "Open automations",
  });
  add({
    id: "release-drafts",
    count: c.draftReleaseNotes,
    text: noun(c.draftReleaseNotes, "release note draft not published yet", "release note drafts not published yet"),
    tone: "watch",
    href: "/admin/release-notes",
    linkLabel: "Open release notes",
  });

  return rows;
}
