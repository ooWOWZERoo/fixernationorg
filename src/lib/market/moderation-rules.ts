// Rules for reviewing listings: the reasons admins write and the review checklist.
// What can't be sold is in prohibited-policy.ts and prohibited-rules.ts. Pure: no imports.

export const REASON_MAX = 1000;

/** Where a listing sits in the admin list. */
export const MODERATION_STATUSES = ["PENDING_REVIEW", "APPROVED", "UNPUBLISHED", "REJECTED"] as const;
export type ModerationStatus = (typeof MODERATION_STATUSES)[number];

/** Returns a message when the reason can't be used, otherwise null. */
export function reasonProblem(reason: string, what: string): string | null {
  const text = reason.trim();
  if (text === "") return "Write " + what + " so the seller knows what to do next.";
  if (text.length > REASON_MAX) return "Keep " + what + " to " + REASON_MAX + " characters. It's " + text.length + " now.";
  return null;
}

/**
 * What a reviewer ticks when something is wrong. `text` is what the seller reads.
 * The wording is a starting point for the owner to adjust, not policy.
 */
export const REVIEW_CHECKLIST = [
  { id: "category", label: "Doesn't fit its category", text: "The listing doesn't fit the category you picked." },
  { id: "pictures", label: "Pictures are missing or don't show the item", text: "The pictures are missing, unclear, or don't show what you're selling." },
  { id: "details", label: "Title or description is unclear or misleading", text: "The title or description is unclear or doesn't match what you're selling." },
  { id: "price", label: "Price or options look wrong", text: "The price or the options need a second look." },
  { id: "prohibited", label: "Counterfeit, unsafe, recalled or not allowed", text: "This item looks like something we can't allow on Fixer Market." },
] as const;
export type ChecklistId = (typeof REVIEW_CHECKLIST)[number]["id"];

/** The seller-facing reason: each ticked item on its own line, then the reviewer's own note. */
export function composeRejectionReason(checked: readonly string[], note: string): string {
  const lines = REVIEW_CHECKLIST.filter((c) => checked.includes(c.id)).map((c) => "- " + c.text);
  const extra = note.trim();
  return [...(lines.length > 0 && extra !== "" ? [lines.join("\n"), ""] : lines), ...(extra !== "" ? [extra] : [])].join("\n").trim();
}
