// The launch drills (BUILD_SPEC_M5, SP-M5h). Pure: no imports.

export const DRILLS = [
  { id: "D1", scenario: "An order with items from two sellers, paid and paid out", show: "Each seller, Fixer Nation and the referrer have the right amounts, and the reserve is kept back." },
  { id: "D2", scenario: "A partial refund, then a full one, after the payout", show: "Every cent goes back, and the reserve is used first." },
  { id: "D3", scenario: "A booking: deposit, completion, balance, release", show: "Both charges match Stripe." },
  { id: "D4", scenario: "Bookings canceled before and after the cutoff, and a no-show", show: "The ledger settles each way." },
  { id: "D5", scenario: "A return case that's approved", show: "The refund waits until the item is back, and only that seller is held." },
  { id: "D6", scenario: "A buyer protection claim when the seller has too little money", show: "The amount is split the way the policy page says." },
  { id: "D7", scenario: "A \"not received\" dispute, answered with winning_evidence", show: "The money comes back, the hold is lifted and nothing is taken from the seller." },
  { id: "D8", scenario: "A \"not received\" dispute, answered with losing_evidence", show: "The seller's share is taken back the way the policy page says, and sales tax doesn't change." },
  { id: "D9", scenario: "Two bank inquiries: one refunded in full, one escalated", show: "The refund works, then it's refused once the inquiry is a dispute." },
  { id: "D10", scenario: "An early fraud warning", show: "A hold and an item in the queue, with no automatic refund." },
  { id: "D11", scenario: "Storefront hidden and payouts paused while orders are open", show: "Buyers still see their orders, and nothing is paid out." },
  { id: "D12", scenario: "Every webhook from D7 and D8 sent again", show: "Nothing changes." },
] as const;

export type DrillId = (typeof DRILLS)[number]["id"];
export const DRILL_IDS = DRILLS.map((d) => d.id) as [DrillId, ...DrillId[]];
/** Gate item 1. */
export const END_TO_END_DRILLS: readonly DrillId[] = ["D1", "D2", "D3", "D4"];
/** Gate item 5. */
export const ROLLBACK_DRILL: DrillId = "D11";

export interface DrillFact {
  seq: number;
  drill: string;
  result: "PASS" | "FAIL";
  simulated: boolean;
  stripeMode: string;
}

export type DrillStanding = "passed" | "failed" | "only_simulated" | "not_run";

const REAL_MODES: readonly string[] = ["test", "live"];

/**
 * Where a drill stands. The latest run counts, except that a pass on simulated Stripe never does:
 * it can't stand in for a real one. Test and live mode both count. A failure always counts, however
 * it was run. Pass in the runs of one site only.
 */
export function drillStanding(runs: readonly DrillFact[], drill: DrillId): DrillStanding {
  const own = runs.filter((r) => r.drill === drill).sort((a, b) => b.seq - a.seq);
  if (own.length === 0) return "not_run";
  const latest = own.find((r) => r.result === "FAIL" || (!r.simulated && REAL_MODES.includes(r.stripeMode)));
  if (!latest) return "only_simulated";
  return latest.result === "PASS" ? "passed" : "failed";
}
