// The one function the rest of the app calls to record a business outcome.
// It binds the real database to recordOutcome (outcomes.ts), which holds all
// the rules. Always `await` it just before sending the response: the work is
// two or three small queries, it never throws, and serverless functions can be
// frozen the moment the response goes out, which would drop an un-awaited write.

import { db } from "@/lib/db";
import { recordOutcome, type OutcomeInput, type OutcomeResult } from "./outcomes";

export function trackOutcome(input: OutcomeInput): Promise<OutcomeResult> {
  return recordOutcome(db, input);
}
