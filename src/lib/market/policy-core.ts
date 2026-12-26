// Fixer Market M5 policy values (BUILD_SPEC_M5 G13). Pure: no imports.
//
// Every value starts UNSET in the database. A feature that needs one stays off
// until a Super Admin sets it. Nothing here is ever used as a fallback: the
// "recommended" strings exist only to show on the admin screen and to fill the
// form when an admin asks. Values are stored as Setting rows named
// market.policy.<key>.

export const POLICY_GROUPS = [
  "Holds and reserves",
  "Returns",
  "Buyer protection",
  "Cases",
  "Disputes",
  "Reviews",
  "Reports and badges",
  "Scorecards",
  "Launch gate",
] as const;
export type PolicyGroup = (typeof POLICY_GROUPS)[number];

export type PolicySpec =
  | { type: "int"; min: number; max: number; unit: string }
  | { type: "bool" }
  | { type: "enum"; options: readonly { value: string; label: string }[] }
  | { type: "set"; options: readonly { value: string; label: string }[] };

export type PolicyValue = number | boolean | string | string[];

export interface PolicyDef {
  group: PolicyGroup;
  label: string;
  help: string;
  /** The open decision in docs/market/BUILD_SPEC_M5.md (OD1 to OD24). */
  decision: string;
  spec: PolicySpec;
  /** As it would be stored. Shown to admins; never used as a fallback. */
  recommended: string;
  /** The owner-approved rule this follows (docs/market/APPROVED_RULES.md), or null when it only follows the spec's suggestion. */
  approvedRule: string | null;
  /** What stays off until this is set. */
  keepsOff: { sprint: string; feature: string };
}

const SELLER_RETURN_SHIPPING = [
  { value: "seller_when_faulty", label: "Seller pays when the item is wrong or faulty, buyer pays for a change of mind" },
  { value: "seller_always", label: "Seller always pays" },
  { value: "buyer_always", label: "Buyer always pays" },
] as const;

export const POLICY_DEFS = {
  "reserves.newSellerBps": {
    group: "Holds and reserves",
    label: "Reserve held back from new sellers",
    help: "A share of each new seller's earnings that we keep for a while to cover refunds and bank disputes. It applies to sellers on the New tier only, and only to orders sold under terms that name a reserve. This number is the one used.",
    decision: "OD1",
    spec: { type: "int", min: 0, max: 5000, unit: "basis points (100 = 1%)" },
    recommended: "1000",
    approvedRule: null,
    keepsOff: { sprint: "M5a", feature: "Seller reserves" },
  },
  "reserves.releaseDays": {
    group: "Holds and reserves",
    label: "How long a reserve is held",
    help: "Counted from the day the order becomes eligible for payout. Card disputes can arrive up to 120 days after payment, so a shorter period leaves a gap. The terms have to name a period too, and this number is the one used.",
    decision: "OD2",
    spec: { type: "int", min: 0, max: 365, unit: "days after payout eligibility" },
    recommended: "90",
    approvedRule: null,
    keepsOff: { sprint: "M5a", feature: "Seller reserves" },
  },
  "holds.newSellerDays": {
    group: "Holds and reserves",
    label: "Extra payout wait for new sellers",
    help: "Days added to the ordinary payout wait of a New seller whose terms name a hold. The whole wait is never shorter than the \"Payout wait for new sellers\" rule on the Marketplace page.",
    decision: "OD3",
    spec: { type: "int", min: 0, max: 365, unit: "extra days" },
    recommended: "7",
    approvedRule: "R7: new sellers wait 14 days instead of 7",
    keepsOff: { sprint: "M5a", feature: "The new-seller payout wait" },
  },
  "returns.windowDays": {
    group: "Returns",
    label: "Return window",
    help: "How long after delivery a buyer can ask to return an item. Each seller also states their own return terms on the listing.",
    decision: "OD5",
    spec: { type: "int", min: 0, max: 365, unit: "days after delivery" },
    recommended: "30",
    approvedRule: "Provisional M5 rule: each seller states their own return terms",
    keepsOff: { sprint: "M5b", feature: "Return requests" },
  },
  "returns.shippingPayer": {
    group: "Returns",
    label: "Who pays return shipping",
    help: "The default when the seller's own terms don't say.",
    decision: "OD5",
    spec: { type: "enum", options: SELLER_RETURN_SHIPPING },
    recommended: "seller_when_faulty",
    approvedRule: null,
    keepsOff: { sprint: "M5b", feature: "Return requests" },
  },
  "returns.restockingFeeBps": {
    group: "Returns",
    label: "Restocking fee",
    help: "Taken from a refund when an item comes back. Zero means no fee.",
    decision: "OD5",
    spec: { type: "int", min: 0, max: 5000, unit: "basis points (100 = 1%)" },
    recommended: "0",
    approvedRule: null,
    keepsOff: { sprint: "M5b", feature: "Return requests" },
  },
  "protection.windowDays": {
    group: "Buyer protection",
    label: "Buyer protection window",
    help: "How long a buyer can make a claim. It runs from the estimated delivery date, or the service date for a booking.",
    decision: "OD6",
    spec: { type: "int", min: 1, max: 365, unit: "days" },
    recommended: "90",
    approvedRule: "Provisional M5 rule: 90 days from the estimated delivery date",
    keepsOff: { sprint: "M5b", feature: "Buyer protection claims" },
  },
  "protection.claimCap": {
    group: "Buyer protection",
    label: "Most a claim can pay out",
    help: "Protection covers an item that never arrived and an item that isn't as described, or a service that wasn't done as promised.",
    decision: "OD6",
    spec: {
      type: "enum",
      options: [
        { value: "line_amount_paid", label: "What the buyer paid for that item or service" },
        { value: "order_amount_paid", label: "What the buyer paid that seller for everything on the order" },
      ],
    },
    recommended: "line_amount_paid",
    approvedRule: null,
    keepsOff: { sprint: "M5b", feature: "Buyer protection claims" },
  },
  "protection.shortfallPayer": {
    group: "Buyer protection",
    label: "Who pays when the seller's money can't cover a refund",
    help: "The seller's reserve and next payouts are used first. This decides who covers whatever is left.",
    decision: "OD7",
    spec: {
      type: "enum",
      options: [
        { value: "seller_then_platform", label: "The seller first, then Fixer Nation covers the rest" },
        { value: "seller_only", label: "The seller only, and the balance stays owed" },
        { value: "platform", label: "Fixer Nation covers it" },
      ],
    },
    recommended: "seller_then_platform",
    approvedRule: "Provisional M5 rule: the seller pays, from their balance or next payout",
    keepsOff: { sprint: "M5c", feature: "Paying out a protection refund" },
  },
  "cases.sellerResponseHours": {
    group: "Cases",
    label: "Seller response time",
    help: "How long a seller has to answer a buyer's case. After that it goes to an admin. Nothing is refunded automatically.",
    decision: "OD8",
    spec: { type: "int", min: 1, max: 720, unit: "hours" },
    recommended: "48",
    approvedRule: "Provisional M5 rule: 48 hours to answer",
    keepsOff: { sprint: "M5b", feature: "Opening a case" },
  },
  "disputes.lossBearer": {
    group: "Disputes",
    label: "Who bears a lost bank dispute",
    help: "A dispute is a chargeback a buyer starts with their bank. Stripe's dispute fees are covered by Fixer Nation either way.",
    decision: "OD10",
    spec: {
      type: "enum",
      options: [
        { value: "seller_goods_platform_fraud", label: "The seller bears the disputed amount. Fixer Nation bears fraud losses" },
        { value: "seller_all", label: "The seller bears every lost dispute" },
        { value: "platform_all", label: "Fixer Nation bears every lost dispute" },
      ],
    },
    recommended: "seller_goods_platform_fraud",
    approvedRule: "Provisional M5 rule: the seller pays for a lost dispute",
    keepsOff: { sprint: "M5d", feature: "Recording the cost of a lost dispute" },
  },
  "disputes.reversalTiming": {
    group: "Disputes",
    label: "When to take back money already sent to a seller",
    help: "Money not yet sent is held straight away either way. This is about money that has already gone out.",
    decision: "OD11",
    spec: {
      type: "enum",
      options: [
        { value: "after_loss_or_accept", label: "Only after a loss, or when we accept the dispute" },
        { value: "at_open", label: "As soon as the dispute opens" },
      ],
    },
    recommended: "after_loss_or_accept",
    approvedRule: null,
    keepsOff: { sprint: "M5d", feature: "Taking back money after a dispute" },
  },
  "disputes.sellerEvidenceHours": {
    group: "Disputes",
    label: "Time for the seller to send evidence",
    help: "How long the seller has to give us what they know about a dispute.",
    decision: "OD12",
    spec: { type: "int", min: 1, max: 720, unit: "hours" },
    recommended: "72",
    approvedRule: null,
    keepsOff: { sprint: "M5d", feature: "Dispute evidence" },
  },
  "disputes.submitBufferHours": {
    group: "Disputes",
    label: "Safety margin before Stripe's deadline",
    help: "We aim to submit evidence at least this long before Stripe's due date. Missing the date loses the dispute.",
    decision: "OD12",
    spec: { type: "int", min: 0, max: 720, unit: "hours before the due date" },
    recommended: "48",
    approvedRule: null,
    keepsOff: { sprint: "M5d", feature: "Dispute evidence" },
  },
  "reviews.windowDays": {
    group: "Reviews",
    label: "How long a buyer can leave a review",
    help: "Only the buyer of that item or service can review it, after it's delivered or done. A refund doesn't remove the right to review.",
    decision: "OD13",
    spec: { type: "int", min: 1, max: 365, unit: "days after delivery or completion" },
    recommended: "90",
    approvedRule: null,
    keepsOff: { sprint: "M5e", feature: "Reviews" },
  },
  "reviews.premoderate": {
    group: "Reviews",
    label: "Check reviews before they appear",
    help: "When on, a review is held until an admin has looked at it. The same checks apply to every star rating.",
    decision: "OD14",
    spec: { type: "bool" },
    recommended: "1",
    approvedRule: null,
    keepsOff: { sprint: "M5e", feature: "Reviews" },
  },
  "reviews.editWindowDays": {
    group: "Reviews",
    label: "How long a buyer can edit a review",
    help: "One edit, checked again afterwards. Zero means no edits.",
    decision: "OD15",
    spec: { type: "int", min: 0, max: 365, unit: "days after posting" },
    recommended: "14",
    approvedRule: null,
    keepsOff: { sprint: "M5e", feature: "Reviews" },
  },
  "reviews.sellerReply": {
    group: "Reviews",
    label: "Let sellers reply to a review",
    help: "One reply per review, checked before it appears. Sellers can't hide or delete a review.",
    decision: "OD15",
    spec: { type: "bool" },
    recommended: "1",
    approvedRule: null,
    keepsOff: { sprint: "M5e", feature: "Seller replies to reviews" },
  },
  "reports.priorityThreshold": {
    group: "Reports and badges",
    label: "Open reports that raise a listing's priority",
    help: "At this many open reports a listing moves up the review queue. Only an admin can hide a listing.",
    decision: "OD16",
    spec: { type: "int", min: 1, max: 100, unit: "open reports" },
    recommended: "3",
    approvedRule: null,
    keepsOff: { sprint: "M5f", feature: "Listing reports" },
  },
  "badges.types": {
    group: "Reports and badges",
    label: "Badges a seller can earn",
    help: "A badge shows only after an admin has checked the issuer's own records and written down what they looked at.",
    decision: "OD18",
    spec: {
      type: "set",
      options: [
        { value: "LICENSE", label: "License" },
        { value: "INSURANCE", label: "Insurance" },
      ],
    },
    recommended: "LICENSE,INSURANCE",
    approvedRule: null,
    keepsOff: { sprint: "M5f", feature: "Credential badges" },
  },
  "badges.expiryRule": {
    group: "Reports and badges",
    label: "How a badge expires",
    help: "An expired badge disappears on its own, even if the daily check hasn't run.",
    decision: "OD18",
    spec: {
      type: "enum",
      options: [
        { value: "admin_sets_date", label: "The admin sets an expiry date when they check it" },
        { value: "issuer_date_required", label: "The issuer's own expiry date is required" },
      ],
    },
    recommended: "admin_sets_date",
    approvedRule: null,
    keepsOff: { sprint: "M5f", feature: "Credential badges" },
  },
  "scorecard.metrics": {
    group: "Scorecards",
    label: "What a scorecard measures",
    help: "Scorecards are for admins and the seller only. Nothing changes automatically because of a score.",
    decision: "OD20",
    spec: {
      type: "set",
      options: [
        { value: "DEFECT_RATE", label: "Order defect rate" },
        { value: "LATE_SHIPMENT", label: "Late shipments" },
        { value: "RESPONSE_TIME", label: "Response time" },
        { value: "CANCELLATION", label: "Seller cancellations" },
        { value: "RATING", label: "Rating" },
      ],
    },
    recommended: "DEFECT_RATE,LATE_SHIPMENT,RESPONSE_TIME,CANCELLATION,RATING",
    approvedRule: null,
    keepsOff: { sprint: "M5g", feature: "Seller scorecards" },
  },
  "scorecard.minOrders": {
    group: "Scorecards",
    label: "Orders needed before a score shows",
    help: "Below this the scorecard says there aren't enough orders yet.",
    decision: "OD20",
    spec: { type: "int", min: 1, max: 1000, unit: "orders" },
    recommended: "10",
    approvedRule: null,
    keepsOff: { sprint: "M5g", feature: "Seller scorecards" },
  },
  "scorecard.defectTargetBps": {
    group: "Scorecards",
    label: "Order defect rate target",
    help: "The share of orders with a problem that a seller should stay under.",
    decision: "OD20",
    spec: { type: "int", min: 0, max: 10000, unit: "basis points (100 = 1%)" },
    recommended: "100",
    approvedRule: "Provisional M5 rule: order defect rate under 1%",
    keepsOff: { sprint: "M5g", feature: "Seller scorecards" },
  },
  "sla.autoCancel": {
    group: "Scorecards",
    label: "Cancel orders a seller never ships",
    help: "When off, an overdue order goes to an admin queue and nobody is refunded automatically.",
    decision: "OD21",
    spec: { type: "bool" },
    recommended: "0",
    approvedRule: null,
    keepsOff: { sprint: "M5g", feature: "Overdue order handling" },
  },
  "sla.cancelGraceHours": {
    group: "Scorecards",
    label: "Hours between the warning and the cancellation",
    help: "Used only when canceling orders a seller never ships is on. The seller gets a warning first. The order is canceled if it still has no tracking number after this many hours.",
    decision: "OD21",
    spec: { type: "int", min: 1, max: 720, unit: "hours" },
    recommended: "48",
    approvedRule: null,
    keepsOff: { sprint: "M5g", feature: "Canceling overdue orders" },
  },
  "inform.salesCount": {
    group: "Scorecards",
    label: "INFORM Consumers Act: sales in 12 months",
    help: "The sales count behind the warning on a seller's page. The warning starts at 75% of it, and only once the sales amount below is set too. The wording asks an admin to check whether the law applies and doesn't say that it does.",
    decision: "OD20",
    spec: { type: "int", min: 1, max: 100000, unit: "sales" },
    recommended: "200",
    approvedRule: "B5: the INFORM Consumers Act may apply at 200 sales and $5,000 in 12 months",
    keepsOff: { sprint: "M5g", feature: "The INFORM warning" },
  },
  "inform.grossCents": {
    group: "Scorecards",
    label: "INFORM Consumers Act: gross sales in 12 months",
    help: "The amount that triggers the warning on a seller's page, in cents. 500000 is $5,000. Only physical goods are counted.",
    decision: "OD20",
    spec: { type: "int", min: 1, max: 999999, unit: "cents" },
    recommended: "500000",
    approvedRule: "B5: the INFORM Consumers Act may apply at 200 sales and $5,000 in 12 months",
    keepsOff: { sprint: "M5g", feature: "The INFORM warning" },
  },
  "launch.headerLink": {
    group: "Launch gate",
    label: "Show a Fixer Market link in the site header",
    help: "Meant to be turned on only after the launch gate is signed off.",
    decision: "OD22",
    spec: { type: "bool" },
    recommended: "0",
    approvedRule: null,
    keepsOff: { sprint: "M5h", feature: "The header link" },
  },
  "launch.reconcileDays": {
    group: "Launch gate",
    label: "Clean reconciliation days before launch",
    help: "How many days in a row the books must match Stripe. The run should also include a refund, a lost dispute and a booking.",
    decision: "OD23",
    spec: { type: "int", min: 1, max: 90, unit: "consecutive days" },
    recommended: "14",
    approvedRule: null,
    keepsOff: { sprint: "M5h", feature: "The launch gate" },
  },
} as const satisfies Record<string, PolicyDef>;

export type PolicyKey = keyof typeof POLICY_DEFS;
export const POLICY_KEYS = Object.keys(POLICY_DEFS) as PolicyKey[];

export const POLICY_PREFIX = "market.policy.";
export const policyKey = (key: PolicyKey): string => POLICY_PREFIX + key;

/** Every market.policy.* row. The general settings API refuses these (it refuses all market.* rows). */
export function isPolicySettingKey(settingKey: string): boolean {
  return settingKey.trim().toLowerCase().startsWith(POLICY_PREFIX);
}

export function isPolicyKey(key: string): key is PolicyKey {
  return Object.prototype.hasOwnProperty.call(POLICY_DEFS, key);
}

const def = (key: PolicyKey): PolicyDef => POLICY_DEFS[key];

export type ParsedPolicy = { ok: true; value: PolicyValue; stored: string } | { ok: false; problem: string };

/** Reads one value. Used for saving and loading alike, so nothing can be saved that can't be read back. */
export function parsePolicy(key: PolicyKey, raw: string | null | undefined): ParsedPolicy {
  if (raw === null || raw === undefined || raw === "") return { ok: false, problem: "This isn't set." };
  const spec = def(key).spec;
  if (spec.type === "int") {
    const n = /^(0|[1-9]\d{0,5})$/.test(raw) ? Number(raw) : NaN;
    if (!(n >= spec.min && n <= spec.max)) return { ok: false, problem: "Enter a whole number from " + spec.min + " to " + spec.max + "." };
    return { ok: true, value: n, stored: String(n) };
  }
  if (spec.type === "bool") {
    if (raw !== "0" && raw !== "1") return { ok: false, problem: "Choose on or off." };
    return { ok: true, value: raw === "1", stored: raw };
  }
  if (spec.type === "enum") {
    if (!spec.options.some((o) => o.value === raw)) return { ok: false, problem: "Choose one of the listed options." };
    return { ok: true, value: raw, stored: raw };
  }
  const parts = raw.split(",");
  const allowed = spec.options.map((o) => o.value);
  if (parts.some((p) => !allowed.includes(p)) || new Set(parts).size !== parts.length) return { ok: false, problem: "Choose from the listed options, each at most once." };
  const ordered = allowed.filter((a) => parts.includes(a));
  return { ok: true, value: ordered, stored: ordered.join(",") };
}

/** Unset (or unusable) is "not configured". It is never replaced by the recommended value. */
export function readPolicy(rows: { key: string; value: string }[], key: PolicyKey): { configured: false; problem?: string } | { configured: true; value: PolicyValue; stored: string } {
  const row = rows.find((r) => r.key === policyKey(key));
  if (!row) return { configured: false };
  const parsed = parsePolicy(key, row.value);
  return parsed.ok ? { configured: true, value: parsed.value, stored: parsed.stored } : { configured: false, problem: parsed.problem };
}

/** One row for the admin screen. Plain data, so it can be sent as JSON. */
export interface PolicyState {
  key: PolicyKey;
  group: PolicyGroup;
  label: string;
  help: string;
  decision: string;
  spec: PolicySpec;
  recommended: string;
  approvedRule: string | null;
  keepsOff: { sprint: string; feature: string };
  configured: boolean;
  /** As stored, even when it can't be used. Null when the row is missing. */
  stored: string | null;
  problem: string | null;
}

export function policyStates(rows: { key: string; value: string }[]): PolicyState[] {
  return POLICY_KEYS.map((key) => {
    const d = def(key);
    const row = rows.find((r) => r.key === policyKey(key));
    const read = readPolicy(rows, key);
    return {
      key,
      group: d.group,
      label: d.label,
      help: d.help,
      decision: d.decision,
      spec: d.spec,
      recommended: d.recommended,
      approvedRule: d.approvedRule,
      keepsOff: d.keepsOff,
      configured: read.configured,
      stored: row?.value ?? null,
      problem: read.configured ? null : (read.problem ?? null),
    };
  });
}

export type PolicySnapshot<K extends PolicyKey = PolicyKey> = { [P in K]: PolicyValue };

/** The values in force for the keys a caller needs, or the list of keys that aren't usable. */
export function resolvePolicies<K extends PolicyKey>(
  rows: { key: string; value: string }[],
  keys: readonly K[],
): { ok: true; values: PolicySnapshot<K> } | { ok: false; missing: K[] } {
  const values: Partial<Record<PolicyKey, PolicyValue>> = {};
  const missing: K[] = [];
  for (const key of keys) {
    const read = readPolicy(rows, key);
    if (read.configured) values[key] = read.value;
    else missing.push(key);
  }
  return missing.length > 0 ? { ok: false, missing } : { ok: true, values: values as PolicySnapshot<K> };
}

/** The sentence a job shows when it can't run: names every unset value, by label and key. */
export function missingPolicyMessage(missing: readonly PolicyKey[]): string {
  return "This can't run until a Super Admin sets these on the Policy page: " + missing.map((k) => def(k).label + " (" + k + ")").join(", ") + ".";
}

/** A stored value in words, for the admin screen. */
export function formatPolicyValue(spec: PolicySpec, stored: string): string {
  if (spec.type === "int") {
    const unit = spec.unit.startsWith("basis points") ? null : spec.unit;
    if (!unit) return Number(stored) / 100 + "%";
    return stored + " " + unit;
  }
  if (spec.type === "bool") return stored === "1" ? "On" : "Off";
  if (spec.type === "enum") return spec.options.find((o) => o.value === stored)?.label ?? stored;
  return stored.split(",").map((v) => spec.options.find((o) => o.value === v)?.label ?? v).join(", ");
}
