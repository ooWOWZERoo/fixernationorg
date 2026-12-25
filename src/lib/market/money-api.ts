import type { NextApiResponse } from "next";
import { errorKind } from "./connect-errors";
import { MarketError, MarketRuleError } from "./errors";

/** For the routes that move money. A refusal says why. Trouble with our own setup is explained to admins only, and the rest is logged and kept vague. */
export function sendMoneyError(res: NextApiResponse, err: unknown, opts: { forAdmin: boolean } = { forAdmin: true }): void {
  if (err instanceof MarketRuleError) {
    res.status(err.status).json({ error: err.message, code: err.code });
    return;
  }
  console.error("[market] money request failed:", errorKind(err));
  if (err instanceof MarketError) {
    res.status(503).json({ error: "This can't be done right now. " + (opts.forAdmin ? err.message : "Try again later, or get in touch with us."), code: err.code });
    return;
  }
  res.status(502).json({ error: "Something went wrong before this finished. Reload the page to see where things stand. It's safe to try again.", code: "money_unclear" });
}
