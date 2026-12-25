import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { RULE_NAMES, requireRules, ruleKey, ruleStates, type RuleName, type RuleState, type RuleValues } from "./rules-core";

type Reader = Pick<Prisma.TransactionClient, "setting">;

const readRows = (names: readonly RuleName[], client: Reader) =>
  client.setting.findMany({ where: { key: { in: names.map(ruleKey) } }, select: { key: true, value: true } });

/** Every rule and whether it can be used, for the admin page. */
export async function loadRuleStates(client: Reader = db): Promise<RuleState[]> {
  return ruleStates(await readRows(RULE_NAMES, client));
}

/** The rules a job needs, read fresh. Throws MarketRuleError naming any that are missing or invalid. */
export async function getMarketRules<K extends RuleName>(names: readonly K[], client: Reader = db): Promise<RuleValues<K>> {
  return requireRules(await readRows(names, client), names);
}
