// Pure helpers for the commercial terms screens: field labels, turning what
// someone types into stored numbers (whole cents and basis points, never floats),
// version status, and the field-by-field comparison between versions.
// The rules themselves stay in terms.ts and the API; this only presents them.
import { MAX_AMOUNT_CENTS, MAX_BPS } from "./money";
import { TERMS_FIELDS, TERMS_SCOPES, isInEffect, type FeePayerName, type TermsFields, type TermsRow, type TermsScopeName } from "./terms";

/** What the "Applies to" list says for each scope. A PRODUCT row points at a marketplace listing. */
export const SCOPE_OPTION_TEXT: Record<TermsScopeName, string> = {
  GLOBAL: "Everyone (global)",
  CATEGORY: "One category",
  TIER: "A seller tier",
  SELLER: "One seller",
  PRODUCT: "One listing",
};
export const SELLER_TIER_NAMES = ["NEW", "TRUSTED", "TOP"] as const;

export type FieldKind = "percent" | "dollars" | "days" | "payer";
export type FieldKey = keyof TermsFields;
export interface FieldDef {
  key: FieldKey;
  label: string;
  help: string;
  kind: FieldKind;
  max: number;
  /** The only value allowed for now, so the form shows it instead of asking. */
  fixed?: FeePayerName;
}
export interface FieldGroup {
  title: string;
  fields: FieldDef[];
}

const def = (d: FieldDef): FieldDef => d;

export const FIELD_GROUPS: FieldGroup[] = [
  {
    title: "Fees",
    fields: [
      def({ key: "takeRateBps", label: "Take rate", help: "The share of each sale line the platform keeps.", kind: "percent", max: MAX_BPS }),
      def({ key: "fixedFeeCents", label: "Fixed fee", help: "A flat amount added once per seller order.", kind: "dollars", max: MAX_AMOUNT_CENTS }),
      def({ key: "minFeeCents", label: "Smallest fee", help: "The least the platform keeps on one sale line.", kind: "dollars", max: MAX_AMOUNT_CENTS }),
      def({ key: "maxFeeCents", label: "Largest fee", help: "The most the platform keeps on one sale line.", kind: "dollars", max: MAX_AMOUNT_CENTS }),
      def({ key: "processingPaidBy", label: "Card processing paid by", help: "Who covers the payment processing cost.", kind: "payer", max: 0 }),
    ],
  },
  {
    title: "Commission and discounts",
    fields: [
      def({ key: "commissionCapBps", label: "Commission cap", help: "The highest affiliate commission rate allowed on a sale.", kind: "percent", max: MAX_BPS }),
      def({ key: "commissionFundedBy", label: "Commission paid by", help: "Affiliate commission always comes out of our fee. Seller-funded commission isn't available yet.", kind: "payer", max: 0, fixed: "PLATFORM" }),
      def({ key: "memberDiscountFundedBy", label: "Member discounts paid by", help: "Who funds discounts given to members.", kind: "payer", max: 0 }),
    ],
  },
  {
    title: "Timing",
    fields: [
      def({ key: "returnWindowDays", label: "Return window", help: "How many days a buyer has to ask for a return.", kind: "days", max: 3650 }),
      def({ key: "payoutDelayDays", label: "Payout delay", help: "How many days before a sale is paid out to the seller.", kind: "days", max: 3650 }),
    ],
  },
  {
    title: "New sellers",
    fields: [
      def({ key: "reserveBps", label: "Reserve", help: "A share of a New seller's earnings to keep back. Leave it blank for no reserve. It also needs both reserve values on the Policy page, and the payout uses those numbers.", kind: "percent", max: MAX_BPS }),
      def({ key: "reserveReleaseDays", label: "Reserve kept for", help: "Counted from the day the order can be paid out. Without it there's no reserve. The Policy page has the number the payout uses.", kind: "days", max: 3650 }),
      def({ key: "holdDaysNewSeller", label: "Hold for new sellers", help: "Extra days a New seller waits for a payout. Leave it blank for none. It also needs the value on the Policy page, and the payout uses that number.", kind: "days", max: 3650 }),
    ],
  },
];

export const ALL_FIELDS: FieldDef[] = FIELD_GROUPS.flatMap((g) => g.fields);
export const FIELD_BY_KEY = Object.fromEntries(ALL_FIELDS.map((f) => [f.key, f])) as Record<FieldKey, FieldDef>;

export const PAYER_LABEL: Record<FeePayerName, string> = { SELLER: "Seller", PLATFORM: "Platform" };

function pad2(frac: string): number {
  return Number((frac + "00").slice(0, 2));
}

/** "15" is 1500 and "15.25" is 1525. Whole numbers only underneath. */
export function parsePercentToBps(text: string): number | null {
  const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(text.trim().replace(/%$/, "").trim());
  if (!m) return null;
  const bps = Number(m[1]) * 100 + pad2(m[2] ?? "");
  return bps <= MAX_BPS ? bps : null;
}

/** "1.5" is 150 cents. A leading $ and commas are fine. */
export function parseDollarsToCents(text: string): number | null {
  const m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(text.trim().replace(/^\$/, "").replace(/,/g, ""));
  if (!m) return null;
  const cents = Number(m[1]) * 100 + pad2(m[2] ?? "");
  return cents <= MAX_AMOUNT_CENTS ? cents : null;
}

export function formatBps(bps: number): string {
  const whole = Math.trunc(bps / 100);
  const frac = bps % 100;
  return frac === 0 ? whole + "%" : whole + "." + String(frac).padStart(2, "0").replace(/0$/, "") + "%";
}

export function formatCents(cents: number): string {
  const whole = Math.trunc(cents / 100);
  return "$" + String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ",") + "." + String(cents % 100).padStart(2, "0");
}

export function formatField(d: FieldDef, value: TermsFields[FieldKey]): string {
  if (value === null || value === undefined) return "Not set";
  if (d.kind === "payer") return PAYER_LABEL[value as FeePayerName] ?? String(value);
  const n = value as number;
  if (d.kind === "percent") return formatBps(n);
  if (d.kind === "dollars") return formatCents(n);
  return n === 1 ? "1 day" : n + " days";
}

/** What goes in the box for a stored value. */
export function fieldToInput(d: FieldDef, value: TermsFields[FieldKey]): string {
  if (value === null || value === undefined) return "";
  if (d.kind === "payer") return String(value);
  const n = value as number;
  if (d.kind === "percent") return formatBps(n).replace("%", "");
  if (d.kind === "dollars") return formatCents(n).slice(1).replace(/,/g, "");
  return String(n);
}

export type TermsForm = Record<FieldKey, string>;

export function emptyForm(): TermsForm {
  return Object.fromEntries(TERMS_FIELDS.map((k) => [k, ""])) as TermsForm;
}

/** Every field starts from the current row, because a blank field in a new version means "inherit". */
export function formFromRow(row: TermsFields | null): TermsForm {
  const form = emptyForm();
  if (!row) return form;
  for (const d of ALL_FIELDS) form[d.key] = fieldToInput(d, row[d.key]);
  return form;
}

/**
 * The starting point for a new version: the current row, with fixed fields set.
 * Global terms must state a fixed value. Narrower ones can keep inheriting it.
 */
export function newVersionForm(row: TermsFields | null, scope: TermsScopeName): TermsForm {
  const form = formFromRow(row);
  for (const d of ALL_FIELDS) if (d.fixed && (scope === "GLOBAL" || form[d.key] !== "")) form[d.key] = d.fixed;
  return form;
}

export type ParsedForm = { ok: true; fields: TermsFields } | { ok: false; errors: Partial<Record<FieldKey, string>> };

export function parseForm(form: TermsForm): ParsedForm {
  const errors: Partial<Record<FieldKey, string>> = {};
  const fields = Object.fromEntries(TERMS_FIELDS.map((k) => [k, null])) as unknown as Record<FieldKey, number | string | null>;
  for (const d of ALL_FIELDS) {
    const raw = (form[d.key] ?? "").trim();
    if (raw === "") continue;
    if (d.kind === "payer") {
      if (raw === "SELLER" || raw === "PLATFORM") fields[d.key] = raw;
      else errors[d.key] = "Choose seller or platform, or leave it blank.";
    } else if (d.kind === "percent") {
      const v = parsePercentToBps(raw);
      if (v === null) errors[d.key] = "Enter a percentage from 0 to 100, with up to two decimals.";
      else fields[d.key] = v;
    } else if (d.kind === "dollars") {
      const v = parseDollarsToCents(raw);
      if (v === null) errors[d.key] = "Enter a dollar amount, like 1.50.";
      else fields[d.key] = v;
    } else {
      if (!/^\d{1,4}$/.test(raw) || Number(raw) > d.max) errors[d.key] = "Enter a whole number of days from 0 to " + d.max + ".";
      else fields[d.key] = Number(raw);
    }
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, fields: fields as unknown as TermsFields };
}

export type FieldChange = { key: FieldKey; label: string; before: string; after: string; kind: "set" | "changed" | "cleared" };

/** Differences between two sets of fields, in screen order. A null "before" means there was no earlier version. */
export function changedFields(before: TermsFields | null, after: TermsFields): FieldChange[] {
  const out: FieldChange[] = [];
  for (const d of ALL_FIELDS) {
    const b = before ? before[d.key] : null;
    const a = after[d.key];
    if (b === a) continue;
    out.push({
      key: d.key,
      label: d.label,
      before: formatField(d, b),
      after: formatField(d, a),
      kind: a === null ? "cleared" : b === null ? "set" : "changed",
    });
  }
  return out;
}

export type VersionStatus = "scheduled" | "in_effect" | "paused" | "ended" | "cancelled";

/** Pass every version of the same scope as `versions`, so one sitting under a temporary version isn't shown as the one that applies. */
export function versionStatus<T extends Pick<TermsRow, "version" | "effectiveFrom" | "effectiveTo">>(row: T, now: Date, versions: T[] = []): VersionStatus {
  if (row.effectiveTo !== null && row.effectiveTo.getTime() <= row.effectiveFrom.getTime()) return "cancelled";
  if (row.effectiveFrom.getTime() > now.getTime()) return "scheduled";
  if (!isInEffect(row, now)) return "ended";
  return versions.some((v) => v.version > row.version && isInEffect(v, now)) ? "paused" : "in_effect";
}

export const VERSION_STATUS_TEXT: Record<VersionStatus, string> = {
  scheduled: "Scheduled",
  in_effect: "In effect",
  paused: "Paused under a temporary version",
  ended: "Ended",
  cancelled: "Cancelled before it started",
};

/** The version in force now, or failing that the newest one. */
export function currentRow<T extends Pick<TermsRow, "version" | "effectiveFrom" | "effectiveTo">>(rows: T[], now: Date): T | null {
  const live = rows.filter((r) => isInEffect(r, now) && versionStatus(r, now) === "in_effect");
  const pool = live.length > 0 ? live : rows;
  return pool.reduce<T | null>((best, r) => (best === null || r.version > best.version ? r : best), null);
}

/** The version that applies once a temporary one ends, or null when nothing in this scope does. */
export function versionAfter<T extends Pick<TermsRow, "version" | "effectiveFrom" | "effectiveTo">>(rows: T[], end: Date): T | null {
  return rows.filter((r) => isInEffect(r, end)).reduce<T | null>((best, r) => (best === null || r.version > best.version ? r : best), null);
}

/**
 * For each field, the row that supplied the value, widest scope first as the
 * resolver does. Only used to label where a resolved value came from; the
 * values themselves always come from the resolver.
 */
export function fieldSources<T extends TermsFields & { scope: TermsScopeName }>(rows: T[]): Record<FieldKey, T | null> {
  const out = Object.fromEntries(TERMS_FIELDS.map((k) => [k, null])) as unknown as Record<FieldKey, T | null>;
  for (const scope of TERMS_SCOPES) {
    for (const row of rows) {
      if (row.scope !== scope) continue;
      for (const k of TERMS_FIELDS) if (row[k] !== null && row[k] !== undefined) out[k] = row;
    }
  }
  return out;
}

export function scopeLabel(scope: TermsScopeName, scopeRef: string | null, name?: string | null): string {
  if (scope === "GLOBAL") return "Everyone";
  if (scope === "TIER") return (scopeRef ? scopeRef.charAt(0) + scopeRef.slice(1).toLowerCase() : "Tier") + " sellers";
  return name || SCOPE_OPTION_TEXT[scope];
}
