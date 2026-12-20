// Plain-language notes for My Fixer Plan, built only from the plan the page
// already loads. Each line states a count or a date the member's own plan
// shows, or nothing is shown.

export interface PlanItemLite {
  status: string; // PENDING | COMPLETED | SKIPPED
}

export interface PlanCounts {
  total: number;
  open: number;
  done: number;
  skipped: number;
}

export interface PlanNote {
  id: string;
  text: string;
  href?: string;
  linkLabel?: string;
}

export const MAX_PLAN_NOTES = 3;

export function planCounts(items: PlanItemLite[]): PlanCounts {
  let open = 0;
  let done = 0;
  let skipped = 0;
  for (const i of items) {
    if (i.status === "PENDING") open++;
    else if (i.status === "COMPLETED") done++;
    else if (i.status === "SKIPPED") skipped++;
  }
  return { total: items.length, open, done, skipped };
}

export function planAgeDays(createdAt: string, nowIso: string): number {
  return Math.max(0, Math.floor((new Date(nowIso).getTime() - new Date(createdAt).getTime()) / 86400000));
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function planNotes(counts: PlanCounts, ageDays: number): PlanNote[] {
  const out: PlanNote[] = [];
  if (counts.total === 0) return out;

  if (counts.open === 0) {
    out.push({
      id: "all-handled",
      text: `All ${plural(counts.total, "item", "items")} in this plan ${counts.total === 1 ? "is" : "are"} done or skipped. Add another item or start a new plan when you're ready.`,
    });
  } else if (ageDays >= 1) {
    out.push({
      id: "plan-age",
      text: `This plan is ${plural(ageDays, "day", "days")} old. ${plural(counts.open, "item is", "items are")} still open.`,
      href: "#open-items",
      linkLabel: "Go to open items",
    });
  }

  if (counts.skipped > 0) {
    out.push({
      id: "skipped",
      text: `You skipped ${plural(counts.skipped, "item", "items")}. You can undo a skip from the Done list.`,
      href: "#done-list",
      linkLabel: "Go to the Done list",
    });
  }

  return out.slice(0, MAX_PLAN_NOTES);
}
