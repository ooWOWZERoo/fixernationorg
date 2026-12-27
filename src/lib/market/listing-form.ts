// Turns what people type into cents and basis points, and back. Pure: no database.
import { depositMessage } from "./listing-gate";
import { effectiveCancelFreeHours } from "./slots-core";
import { freeCancelText } from "./storefront-core";
import { RETURN_LIMITS, type ReturnColumns, type ReturnShippingPayerName } from "./return-terms";

/** "12.50", "$12.5" or "12" as cents. Null for anything else, including more than two decimals. */
export function parseDollars(text: string): number | null {
  // Commas only as thousands separators, so "12,5" is refused rather than read as 125.
  const m = /^\$?\s*(\d{1,3}(?:,\d{3})+|\d{1,7})(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!m) return null;
  const whole = Number(m[1].replace(/,/g, ""));
  if (whole > 9_999_999) return null;
  return whole * 100 + Number((m[2] ?? "").padEnd(2, "0") || "0");
}

export function formatDollars(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return sign + "$" + Math.floor(abs / 100).toLocaleString("en-US") + "." + String(abs % 100).padStart(2, "0");
}

/** The plain number for an input box: 1250 becomes "12.50". */
export function centsToInput(cents: number | null): string {
  return cents === null ? "" : Math.floor(cents / 100) + "." + String(cents % 100).padStart(2, "0");
}

/** "25" or "12.5" percent as basis points (2500, 1250). Null when it isn't 0 to 100 with at most two decimals. */
export function parsePercentToBps(text: string): number | null {
  const m = /^(\d{1,3})(?:\.(\d{1,2}))?%?$/.exec(text.trim());
  if (!m) return null;
  const bps = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0") || "0");
  return bps <= 10_000 ? bps : null;
}

export function bpsToInput(bps: number): string {
  const whole = Math.floor(bps / 100);
  const frac = bps % 100;
  return frac === 0 ? String(whole) : whole + "." + String(frac).padStart(2, "0").replace(/0$/, "");
}

/** What's wrong with a service's deposit, while it's being typed. Null when it's fine, or not filled in yet. */
export function depositHint(price: string, depositPercent: string): string | null {
  const [cents, bps] = [parseDollars(price), parsePercentToBps(depositPercent)];
  return cents === null || bps === null ? null : depositMessage(cents, bps);
}

/** Whole number from a text box, or null when empty. NaN when it isn't a whole number. */
export function parseWhole(text: string): number | null {
  const t = text.trim();
  if (t === "") return null;
  return /^\d{1,9}$/.test(t) ? Number(t) : NaN;
}

// ---- The listing form: what people type, and the request it becomes. ----

export type DraftType = "GOODS_PHYSICAL" | "GOODS_DIGITAL" | "SERVICE";

export interface VariantDraft {
  id?: string;
  label: string;
  sku: string;
  price: string;
  stock: string;
  active: boolean;
  /** Shown beside the stock box. Never sent. */
  reserved?: number;
}

export interface ServiceDraft {
  durationMinutes: string;
  depositPercent: string;
  cancelFreeHours: string;
  cancelPolicyNote: string;
  leadTimeHours: string;
  licenseNote: string;
  insuranceNote: string;
  serviceAreaNote: string;
}

export interface ReturnsDraft {
  /** Empty until the seller chooses. */
  accepted: "" | "yes" | "no";
  windowDays: string;
  shippingPaidBy: "" | ReturnShippingPayerName;
  feePercent: string;
  note: string;
}

export interface FormDraft {
  type: DraftType;
  title: string;
  description: string;
  categoryId: string;
  price: string;
  handlingDays: string;
  shippingProfileId: string;
  variants: VariantDraft[];
  media: { kind: "IMAGE" | "VIDEO"; url: string }[];
  service: ServiceDraft;
  returns: ReturnsDraft;
}

export const emptyService = (): ServiceDraft => ({
  durationMinutes: "", depositPercent: "", cancelFreeHours: "", cancelPolicyNote: "", leadTimeHours: "0", licenseNote: "", insuranceNote: "", serviceAreaNote: "",
});

export const emptyReturns = (): ReturnsDraft => ({ accepted: "", windowDays: "", shippingPaidBy: "", feePercent: "", note: "" });

export const emptyDraft = (type: DraftType = "GOODS_PHYSICAL"): FormDraft => ({
  type, title: "", description: "", categoryId: "", price: "", handlingDays: "", shippingProfileId: "",
  variants: type === "SERVICE" ? [] : [{ label: "Default", sku: "", price: "", stock: "", active: true }],
  media: [], service: emptyService(), returns: emptyReturns(),
});

/** A request body for the listings API, or the first thing wrong with the form. */
export type BuiltListing = { ok: true; payload: Record<string, unknown> } | { ok: false; error: string };

const orNull = (t: string): string | null => (t.trim() === "" ? null : t.trim());

export function buildListingPayload(d: FormDraft): BuiltListing {
  const fail = (error: string): BuiltListing => ({ ok: false, error });
  if (d.title.trim() === "") return fail("Enter a title.");
  if (d.description.trim() === "") return fail("Enter a description.");
  if (d.categoryId === "") return fail("Pick a category.");
  const price = parseDollars(d.price);
  if (price === null) return fail("Enter the price like 12.50.");
  const physical = d.type === "GOODS_PHYSICAL";
  const handlingDays = physical ? parseWhole(d.handlingDays) : null;
  if (Number.isNaN(handlingDays)) return fail("Handling time must be a whole number of days.");

  const variants: Record<string, unknown>[] = [];
  for (const [i, v] of d.variants.entries()) {
    const where = "Option " + (i + 1) + ": ";
    if (v.label.trim() === "") return fail(where + "enter a name.");
    const override = v.price.trim() === "" ? null : parseDollars(v.price);
    if (v.price.trim() !== "" && override === null) return fail(where + "enter the price like 12.50, or leave it blank to use the listing price.");
    const stock = physical ? parseWhole(v.stock) : null;
    if (Number.isNaN(stock)) return fail(where + "stock must be a whole number, or blank for no limit.");
    variants.push({ ...(v.id ? { id: v.id } : {}), label: v.label.trim(), sku: orNull(v.sku), priceCents: override, stockQty: stock, active: v.active });
  }

  let service: Record<string, unknown> | null = null;
  if (d.type === "SERVICE") {
    const s = d.service;
    const duration = parseWhole(s.durationMinutes);
    if (duration === null || Number.isNaN(duration) || duration < 1) return fail("Enter how many minutes the service takes.");
    const deposit = parsePercentToBps(s.depositPercent);
    if (deposit === null) return fail("Enter the deposit as a percent from 0 to 100.");
    const free = parseWhole(s.cancelFreeHours);
    if (Number.isNaN(free)) return fail("Free-cancellation hours must be a whole number, or blank.");
    const lead = parseWhole(s.leadTimeHours);
    if (lead === null || Number.isNaN(lead)) return fail("Enter how many hours of notice you need. Use 0 if none.");
    service = {
      durationMinutes: duration, depositBps: deposit, cancelFreeHours: free, cancelPolicyNote: orNull(s.cancelPolicyNote), leadTimeHours: lead,
      licenseNote: orNull(s.licenseNote), insuranceNote: orNull(s.insuranceNote), serviceAreaNote: orNull(s.serviceAreaNote),
    };
  }

  let returns: Record<string, unknown> | null = null;
  if (d.type !== "SERVICE" && d.returns.accepted === "no") {
    returns = { accepted: false, windowDays: null, shippingPaidBy: null, restockingFeeBps: null, note: orNull(d.returns.note) };
  } else if (d.type !== "SERVICE" && d.returns.accepted === "yes") {
    const r = d.returns;
    const days = parseWhole(r.windowDays);
    if (days === null || Number.isNaN(days) || days < 1 || days > RETURN_LIMITS.windowDays) return fail("Enter how many days buyers have to return it, from 1 to " + RETURN_LIMITS.windowDays + ".");
    if (r.shippingPaidBy === "") return fail("Say who pays for return shipping.");
    const fee = r.feePercent.trim() === "" ? 0 : parsePercentToBps(r.feePercent);
    if (fee === null || fee > RETURN_LIMITS.restockingFeeBps) return fail("Enter the restocking fee as a percent up to " + RETURN_LIMITS.restockingFeeBps / 100 + ", or leave it blank for no fee.");
    returns = { accepted: true, windowDays: days, shippingPaidBy: r.shippingPaidBy, restockingFeeBps: fee, note: orNull(r.note) };
  }

  return {
    ok: true,
    payload: {
      type: d.type, title: d.title.trim(), description: d.description.trim(), categoryId: d.categoryId, taxCode: null, priceCents: price,
      handlingDays, shippingProfileId: physical ? orNull(d.shippingProfileId) : null,
      variants, media: d.media.filter((m) => m.url.trim() !== "").map((m) => ({ kind: m.kind, url: m.url.trim() })), service, returns,
    },
  };
}

/** The saved listing as form text. Only the fields the form uses are read. */
export function draftFromListing(l: {
  type: DraftType; title: string; description: string; categoryId: string; priceCents: number; handlingDays: number | null; shippingProfileId: string | null;
  variants: { id: string; label: string; sku: string | null; priceCents: number | null; stockQty: number | null; reservedQty: number; active: boolean }[];
  media: { kind: "IMAGE" | "VIDEO"; url: string }[];
  serviceDetail: {
    durationMinutes: number; depositBps: number; cancelFreeHours: number | null; cancelPolicyNote: string | null; leadTimeHours: number;
    licenseNote: string | null; insuranceNote: string | null; serviceAreaNote: string | null;
  } | null;
} & Partial<ReturnColumns>): FormDraft {
  const s = l.serviceDetail;
  return {
    type: l.type, title: l.title, description: l.description, categoryId: l.categoryId, price: centsToInput(l.priceCents),
    handlingDays: l.handlingDays === null ? "" : String(l.handlingDays), shippingProfileId: l.shippingProfileId ?? "",
    variants: l.variants.map((v) => ({ id: v.id, label: v.label, sku: v.sku ?? "", price: centsToInput(v.priceCents), stock: v.stockQty === null ? "" : String(v.stockQty), active: v.active, reserved: v.reservedQty })),
    media: l.media.map((m) => ({ kind: m.kind, url: m.url })),
    service: s
      ? {
          durationMinutes: String(s.durationMinutes), depositPercent: bpsToInput(s.depositBps), cancelFreeHours: s.cancelFreeHours === null ? "" : String(s.cancelFreeHours),
          cancelPolicyNote: s.cancelPolicyNote ?? "", leadTimeHours: String(s.leadTimeHours), licenseNote: s.licenseNote ?? "", insuranceNote: s.insuranceNote ?? "", serviceAreaNote: s.serviceAreaNote ?? "",
        }
      : emptyService(),
    returns: {
      accepted: l.returnsAccepted == null ? "" : l.returnsAccepted ? "yes" : "no", windowDays: l.returnWindowDays == null ? "" : String(l.returnWindowDays), shippingPaidBy: l.returnShippingPaidBy ?? "",
      feePercent: l.restockingFeeBps ? bpsToInput(l.restockingFeeBps) : "", note: l.returnNote ?? "",
    },
  };
}

/** Under the free cancellation box: what a buyer would get from what's typed now. `cancelDefault` is our own cutoff. */
export function cancelHelp(typed: string, cancelDefault: number | null): string {
  const own = parseWhole(typed);
  const base = "Leave it blank to use our default. Use 0 to let people cancel for free until the start.";
  if (Number.isNaN(own)) return base;
  if (own === null && cancelDefault === null) return base + " We haven't set the default yet, so a service without its own number can't be booked.";
  return base + " Buyers will see: " + freeCancelText(effectiveCancelFreeHours(own, cancelDefault ?? 0)) + ".";
}
