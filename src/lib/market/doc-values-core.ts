// The values that fill the {{markers}} in the marketplace documents. Pure: no imports.
//
// Every value starts unset. The recommended strings exist only to show on the admin
// screen and to fill the form when a Super Admin asks. A missing value is never
// replaced by its recommendation: saving the draft is refused instead. Values are
// Setting rows named market.docvalue.<key>.

/** Every document kind (the MarketDocKind values in the schema; a unit test checks) and what admins see it called. */
export const DOC_NAMES = {
  SELLER_AGREEMENT: "Seller agreement",
  BUYER_TERMS: "Buyer terms",
  BUYER_PROTECTION: "Buyer protection",
  PROHIBITED_ITEMS: "Prohibited Items Policy",
} as const;
export type DocName = keyof typeof DOC_NAMES;
export const DOC_KINDS = Object.keys(DOC_NAMES) as [DocName, ...DocName[]];

export type DocValueKind = "text" | "days" | "money_text" | "date";

export interface DocValueDef {
  label: string;
  help: string;
  kind: DocValueKind;
  /** Shown to admins as the recommended value; never used as a fallback. Null when only the owner can say. */
  defaultValue: string | null;
  /** The texts in docs/market/final that have this marker (a unit test checks). */
  usedIn: readonly DocName[];
  /** The audit log says that it changed or was used, but not what it says. */
  keepOutOfAudit?: true;
}

export const DOC_VALUE_DEFS = {
  legalEntity: {
    label: "Company legal name",
    help: "The full legal name, company type and state. The company name we know is Visual Solutions Source LLC. Example: Visual Solutions Source LLC, a (state) limited liability company, doing business as Fixer Nation. Leave off the period at the end.",
    kind: "text",
    defaultValue: null,
    usedIn: ["SELLER_AGREEMENT", "BUYER_TERMS"],
  },
  legalNoticeAddress: {
    label: "Address for legal notices",
    help: "The postal address and email where people send legal notices. Leave off the period at the end. The audit log records that this changed, but not the address.",
    kind: "text",
    defaultValue: null,
    usedIn: ["SELLER_AGREEMENT", "BUYER_TERMS"],
    keepOutOfAudit: true,
  },
  effectiveDate: {
    label: "Effective date",
    help: "The day the documents take effect. It appears in the text as year-month-day.",
    kind: "date",
    defaultValue: null,
    usedIn: ["SELLER_AGREEMENT", "BUYER_TERMS", "BUYER_PROTECTION"],
  },
  sellerAddressDeletionDays: {
    label: "Days a seller may keep a buyer's address",
    help: "Counted from delivery or completion. After that the seller has to delete their own copies.",
    kind: "days",
    defaultValue: "30",
    usedIn: ["SELLER_AGREEMENT"],
  },
  sellerTerminationNoticeDays: {
    label: "Notice before we end a seller's agreement",
    help: "For ending the agreement when the seller hasn't broken it, for example if Fixer Market closes.",
    kind: "days",
    defaultValue: "30",
    usedIn: ["SELLER_AGREEMENT"],
  },
  termsChangeNoticeDays: {
    label: "Notice before a change to the terms",
    help: "How long sellers get before a change that raises fees, reduces their rights or affects what they can sell.",
    kind: "days",
    defaultValue: "30",
    usedIn: ["SELLER_AGREEMENT", "PROHIBITED_ITEMS"],
  },
  sellerLiabilityCap: {
    label: "Most we could owe a seller",
    help: "Finishes the sentence \"our total liability to you is limited to\". Leave off the period at the end.",
    kind: "money_text",
    defaultValue: "the platform fees we received from you in the 12 months before the claim",
    usedIn: ["SELLER_AGREEMENT"],
  },
  buyerLiabilityCap: {
    label: "Most we could owe a buyer",
    help: "Finishes the sentence \"our total liability to you is limited to\". Leave off the period at the end.",
    kind: "money_text",
    defaultValue: "the fees we received on the order the claim is about",
    usedIn: ["BUYER_TERMS"],
  },
  disputeMethod: {
    label: "How disputes with us are settled",
    help: "Courts, small claims, mediation or arbitration. Write full sentences and end with a period.",
    kind: "text",
    defaultValue: "Small claims court where the claim qualifies, and otherwise the courts named below. Neither of us has to use arbitration.",
    usedIn: ["SELLER_AGREEMENT", "BUYER_TERMS"],
  },
  governingState: {
    label: "State whose law applies",
    help: "The state only, for example New York.",
    kind: "text",
    defaultValue: null,
    usedIn: ["SELLER_AGREEMENT", "BUYER_TERMS"],
  },
  venueCountyState: {
    label: "County and state of the courts",
    help: "Where a court case has to be brought. Give the county and the state.",
    kind: "text",
    defaultValue: null,
    usedIn: ["SELLER_AGREEMENT", "BUYER_TERMS"],
  },
  holdLimitText: {
    label: "How long a payout hold can last",
    help: "Write full sentences and end with a period. \"Old payout holds\" is a rule on the Marketplace page. While it's empty there's no list of old holds.",
    kind: "text",
    defaultValue: "There is no fixed maximum. A hold ends when the case or review behind it ends, or when a Super Admin releases it. If a number of days is saved as Old payout holds, every hold older than that is listed for a Super Admin to look at again.",
    usedIn: ["SELLER_AGREEMENT"],
  },
  closedShopMoneyRule: {
    label: "Money owed to a shop that was suspended when it closed",
    help: "What happens to that money. This is still an open owner decision (decision 90), so there's no recommended value. Write full sentences and end with a period.",
    kind: "text",
    defaultValue: null,
    usedIn: ["SELLER_AGREEMENT"],
  },
  prohibitedContact: {
    label: "Contact for prohibited items questions",
    help: "An address or page for questions, approvals and asking for a second look.",
    kind: "text",
    defaultValue: null,
    usedIn: ["PROHIBITED_ITEMS"],
  },
  prohibitedResponseDays: {
    label: "Days to answer a request for a second look",
    help: "How long we take to answer a seller who thinks we got a listing wrong.",
    kind: "days",
    defaultValue: "7",
    usedIn: ["PROHIBITED_ITEMS"],
  },
  prohibitedUrgentContact: {
    label: "Contact for urgent safety matters",
    help: "Who handles urgent safety, child safety and law enforcement matters. The policy text has no place for this yet, so saving it doesn't change any document.",
    kind: "text",
    defaultValue: null,
    usedIn: [],
  },
  prohibitedPolicyUrl: {
    label: "Where the Prohibited Items Policy is published",
    help: "The full web address. The other documents send people there. The page opens once the policy is published on the Agreements page and Fixer Market is on. Leave off the period at the end.",
    kind: "text",
    defaultValue: "https://fixernation.org/market/prohibited-items",
    usedIn: ["SELLER_AGREEMENT", "BUYER_TERMS", "BUYER_PROTECTION"],
  },
} as const satisfies Record<string, DocValueDef>;

export type DocValueKey = keyof typeof DOC_VALUE_DEFS;
export const DOC_VALUE_KEYS = Object.keys(DOC_VALUE_DEFS) as DocValueKey[];

const DOC_VALUE_PREFIX = "market.docvalue.";
export const docValueKey = (key: DocValueKey): string => DOC_VALUE_PREFIX + key;

export function isDocValueKey(key: string): key is DocValueKey {
  return Object.prototype.hasOwnProperty.call(DOC_VALUE_DEFS, key);
}

export const docValueDef = (key: DocValueKey): DocValueDef => DOC_VALUE_DEFS[key];

export const MAX_DOC_VALUE = 600;
const MAX_DAYS = 3650;

export type ParsedDocValue = { ok: true; stored: string } | { ok: false; problem: string };

function isRealDate(text: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const d = new Date(text + "T00:00:00Z");
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === text;
}

/** Reads one value. Used for saving and loading alike, so nothing can be saved that can't be read back. */
export function parseDocValue(key: DocValueKey, raw: string | null | undefined): ParsedDocValue {
  const text = (raw ?? "").trim();
  const no = (problem: string): ParsedDocValue => ({ ok: false, problem });
  if (text === "") return no("Enter a value.");
  const { kind } = docValueDef(key);
  if (kind === "days") {
    return /^[1-9]\d{0,3}$/.test(text) && Number(text) <= MAX_DAYS ? { ok: true, stored: text } : no("Enter a whole number of days from 1 to " + MAX_DAYS + ".");
  }
  if (kind === "date") return isRealDate(text) ? { ok: true, stored: text } : no("Enter a real date as YYYY-MM-DD.");
  if (text.length > MAX_DOC_VALUE) return no("Keep it to " + MAX_DOC_VALUE + " characters or fewer.");
  if (/[\r\n]/.test(text)) return no("Write it on one line.");
  if (/\{\{|\}\}/.test(text)) return no("Take out the double curly brackets.");
  if (/<[a-z/!?]/i.test(text)) return no("Take out the HTML tags.");
  if (text.includes("\u2014")) return no("Take out the em dash. Use a comma or a period.");
  if (hasUnfilledPlaceholder(text)) return no("Replace the \"OWNER TO FILL\" note with the real value.");
  return { ok: true, stored: text };
}

/** Exactly two curly brackets on each side of one plain word. Anything else is ordinary text. */
const TOKEN = /(?<!\{)\{\{([A-Za-z][A-Za-z0-9]*)\}\}(?!\})/g;

/** The marker names in a text, each once, in the order they appear. */
export function findTokens(body: string): string[] {
  return [...new Set([...body.matchAll(TOKEN)].map((m) => m[1]))];
}

/** True while a text still has a blank for the owner, or anything that could be a marker. */
export function hasUnfilledPlaceholder(text: string): boolean {
  return /\[\s*OWNER TO FILL/i.test(text) || text.includes("{{");
}

type Row = { key: string; value: string };
export type FilledDocument = { ok: true; body: string; used: Partial<Record<DocValueKey, string>> } | { ok: false; missing: DocValueKey[]; unknown: string[] };

/** Swaps every marker for its saved value, in one pass. Refuses the whole text when any of them has none. */
export function fillDocument(body: string, rows: readonly Row[]): FilledDocument {
  const used: Partial<Record<DocValueKey, string>> = {};
  const missing: DocValueKey[] = [];
  const unknown: string[] = [];
  for (const name of findTokens(body)) {
    if (!isDocValueKey(name)) {
      unknown.push(name);
      continue;
    }
    const parsed = parseDocValue(name, rows.find((r) => r.key === docValueKey(name))?.value);
    if (parsed.ok) used[name] = parsed.stored;
    else missing.push(name);
  }
  if (missing.length > 0 || unknown.length > 0) return { ok: false, missing, unknown };
  return { ok: true, used, body: body.replace(TOKEN, (_marker, name: DocValueKey) => used[name] as string) };
}

export function unfilledMessage(missing: readonly DocValueKey[], unknown: readonly string[]): string {
  return [
    missing.length > 0 ? "Set these first: " + missing.map((k) => docValueDef(k).label).join(", ") + "." : "",
    unknown.length > 0 ? "These markers don't match any document value, so check the spelling: " + unknown.map((n) => "{{" + n + "}}").join(", ") + "." : "",
  ].filter(Boolean).join(" ");
}

/** What the audit log keeps about the values used. A list, because the scrubber blanks any field with "address" in its name. */
export function auditableValues(used: Partial<Record<DocValueKey, string>>): { key: DocValueKey; value?: string }[] {
  return (Object.keys(used) as DocValueKey[]).map((key) => (docValueDef(key).keepOutOfAudit ? { key } : { key, value: used[key] }));
}

/** One row for the admin screen. Plain data, so it can be sent as JSON. */
export interface DocValueState {
  key: DocValueKey;
  label: string;
  help: string;
  kind: DocValueKind;
  usedIn: DocName[];
  recommended: string | null;
  configured: boolean;
  /** As stored, even when it can't be used. Null when the row is missing. */
  stored: string | null;
  problem: string | null;
}

export function docValueStates(rows: readonly Row[]): DocValueState[] {
  return DOC_VALUE_KEYS.map((key) => {
    const d = docValueDef(key);
    const stored = rows.find((r) => r.key === docValueKey(key))?.value ?? null;
    const parsed = parseDocValue(key, stored);
    return {
      key, label: d.label, help: d.help, kind: d.kind, usedIn: [...d.usedIn], recommended: d.defaultValue,
      configured: parsed.ok, stored, problem: stored === null || parsed.ok ? null : parsed.problem,
    };
  });
}
