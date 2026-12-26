// The evidence for a bank dispute: what goes into it and what's filled in from the order. It has the
// buyer's address, email and messages in it, so it's kept on the dispute and goes to Stripe, and
// never into an audit entry, an email or a log. Pure, apart from loadEvidenceFacts().
import type { Prisma } from "@prisma/client";
import { KIND_TEXT } from "./case-text";
import type { DisputeEvidence, EvidenceField } from "./gateway/types";
import { formatCents } from "./terms-form";

/** Stripe's limit for all of the text together (C9). */
export const EVIDENCE_MAX_CHARS = 150_000;
export const SELLER_EVIDENCE = { min: 10, max: 20_000 };

export const FIELD_TEXT: Record<EvidenceField, { label: string; long?: true }> = {
  product_description: { label: "What was sold", long: true },
  customer_name: { label: "Buyer's name" },
  customer_email_address: { label: "Buyer's email" },
  customer_purchase_ip: { label: "Internet address the buyer ordered from" },
  shipping_address: { label: "Delivery address", long: true },
  shipping_carrier: { label: "Carrier" },
  shipping_date: { label: "Ship date" },
  shipping_tracking_number: { label: "Tracking number" },
  service_date: { label: "Service date" },
  refund_policy_disclosure: { label: "How the buyer was shown the terms", long: true },
  uncategorized_text: { label: "What happened, in your own words", long: true },
};
export const FORM_FIELDS = Object.keys(FIELD_TEXT) as EvidenceField[];

export interface EvidenceDraft {
  /** Goes up with every save, when an answer turns out not to have been sent, and when a question becomes a dispute. It keeps two admins from overwriting each other, and gives each new request to Stripe a key of its own. */
  version: number;
  fields: DisputeEvidence;
  /** What each seller wrote, by order part. */
  seller: Record<string, { text: string; at: string }>;
  /** How many answers Stripe already counted when the bank started waiting for this one. */
  sentBefore?: number;
}
export const draftOf = (json: unknown): EvidenceDraft => ({ version: 0, fields: {}, seller: {}, ...(json as Partial<EvidenceDraft> | null) });

export const evidenceLength = (fields: DisputeEvidence): number => Object.values(fields).reduce((n, v) => n + (v?.length ?? 0), 0);

/** Trimmed, and without the empty ones. */
export function cleanEvidence(fields: DisputeEvidence): DisputeEvidence {
  return Object.fromEntries(FORM_FIELDS.flatMap((f) => (fields[f]?.trim() ? [[f, fields[f]!.trim()]] : [])));
}

/** Stripe keeps what an earlier save sent unless it's told to clear it. */
export const fullEvidence = (fields: DisputeEvidence): DisputeEvidence => Object.fromEntries(FORM_FIELDS.map((f) => [f, fields[f] ?? ""]));

// ---- Filling it in ----

export interface EvidenceFacts {
  buyer: { name: string | null; email: string };
  paidAt: Date | null;
  shippingAddress: unknown;
  /** The ip is only there when they were accepted with this very order. */
  terms: { title: string; version: number; acceptedAt: Date; ip: string | null } | null;
  parts: {
    shop: string;
    items: { title: string; quantity: number; paidCents: number }[];
    shippedAt: Date | null;
    carrier: string | null;
    trackingNumber: string | null;
    deliveredAt: Date | null;
    deliveredBy: string | null;
    sellerText: string | null;
  }[];
  booking: { startAt: Date; completedAt: Date | null; confirmedByBuyerAt: Date | null; serviceAddress: unknown; timezone: string } | null;
  cases: { kind: keyof typeof KIND_TEXT; createdAt: Date; messages: { by: "BUYER" | "SELLER" | "ADMIN" | "SYSTEM"; body: string; at: Date }[] }[];
}

const day = (d: Date) => d.toISOString().slice(0, 10);
const time = (d: Date) => d.toISOString().slice(0, 16).replace("T", " ") + " UTC";
const ADDRESS_FIELDS = ["line1", "line2", "city", "state", "postalCode", "zip", "country"];

/** The address the way Stripe gives it at checkout, with the name around it, or a service address. */
function addressFields(address: unknown): Record<string, string> {
  const a = (address && typeof address === "object" ? address : {}) as Record<string, unknown>;
  const inner = (a.address && typeof a.address === "object" ? { ...a.address, name: a.name } : a) as Record<string, unknown>;
  return Object.fromEntries(Object.entries(inner).filter((e): e is [string, string] => typeof e[1] === "string" && e[1] !== ""));
}

export function addressText(address: unknown): string {
  const a = addressFields(address);
  return ["name", ...ADDRESS_FIELDS].flatMap((f) => (a[f] ? [a[f]] : [])).join(", ");
}

/** Whether two addresses are the same place, going by the street and the first five digits of the ZIP code. Null when one is missing. */
export function sameAddress(a: unknown, b: unknown): boolean | null {
  const key = (v: unknown) => {
    const { line1, postalCode, zip } = addressFields(v);
    const code = postalCode ?? zip;
    return line1 && code ? line1.toLowerCase().replace(/[^a-z0-9]/g, "") + "|" + code.slice(0, 5) : null;
  };
  const [x, y] = [key(a), key(b)];
  return x === null || y === null ? null : x === y;
}

const BY = { BUYER: "Buyer", SELLER: "Seller", ADMIN: "Fixer Market team", SYSTEM: "System" } as const;
const DELIVERED_BY: Record<string, string> = { BUYER: "The buyer confirmed it arrived.", AUTO: "It was marked as delivered after the usual wait.", ADMIN: "Our team marked it as delivered." };

/** What we know, laid out for the bank. An admin reads and changes it before anything is sent. */
export function buildEvidence(f: EvidenceFacts): DisputeEvidence {
  const shipped = f.parts.filter((p) => p.shippedAt);
  const story: string[] = [];
  if (f.paidAt) story.push(time(f.paidAt) + ": The buyer paid for the order.");
  for (const p of f.parts) {
    if (p.shippedAt) story.push(time(p.shippedAt) + ": " + p.shop + " shipped the order" + (p.carrier ? " with " + p.carrier : "") + (p.trackingNumber ? ", tracking number " + p.trackingNumber : "") + ".");
    if (p.deliveredAt) story.push(time(p.deliveredAt) + ": The order from " + p.shop + " was delivered. " + (DELIVERED_BY[p.deliveredBy ?? ""] ?? ""));
  }
  if (f.booking) {
    story.push(time(f.booking.startAt) + ": The service was booked for this time.");
    if (f.booking.completedAt) story.push(time(f.booking.completedAt) + ": The provider marked the service as done.");
    if (f.booking.confirmedByBuyerAt) story.push(time(f.booking.confirmedByBuyerAt) + ": The buyer confirmed the service was done.");
    if (sameAddress(f.booking.serviceAddress, f.shippingAddress)) story.push("The service took place at the address the buyer gave at checkout.");
  }
  const cases = f.cases.map((c) => ["Case opened " + time(c.createdAt) + " (" + KIND_TEXT[c.kind].label + ")", ...c.messages.map((m) => time(m.at) + ", " + BY[m.by] + ": " + m.body)].join("\n"));
  const sellers = f.parts.flatMap((p) => (p.sellerText ? ["From the seller, " + p.shop + ":\n" + p.sellerText] : []));
  const terms = f.terms ? "The buyer accepted " + f.terms.title + ", version " + f.terms.version + ", at checkout on " + time(f.terms.acceptedAt) + (f.terms.ip ? " from the internet address " + f.terms.ip : "") + "." : "";
  return cleanEvidence({
    customer_name: f.buyer.name ?? "", customer_email_address: f.buyer.email, customer_purchase_ip: f.terms?.ip ?? "",
    product_description: f.parts.map((p) => p.shop + ": " + p.items.map((i) => i.quantity + " x " + i.title + " (" + formatCents(i.paidCents) + ")").join(", ")).join("\n"),
    shipping_address: shipped.length > 0 ? addressText(f.shippingAddress) : "",
    shipping_carrier: shipped.flatMap((p) => p.carrier ?? []).join(", "), shipping_date: shipped.map((p) => day(p.shippedAt!)).join(", "), shipping_tracking_number: shipped.flatMap((p) => p.trackingNumber ?? []).join(", "),
    service_date: f.booking ? day(f.booking.completedAt ?? f.booking.startAt) : "",
    refund_policy_disclosure: terms,
    uncategorized_text: [story.sort().join("\n"), ...cases, ...sellers].filter(Boolean).join("\n\n"),
  });
}

/** Reads everything buildEvidence() needs. Notes that only admins may read stay out of it. */
export async function loadEvidenceFacts(tx: Prisma.TransactionClient, a: { orderId: string; draft: EvidenceDraft }): Promise<EvidenceFacts> {
  const order = await tx.marketOrder.findUniqueOrThrow({
    where: { id: a.orderId },
    select: {
      buyerId: true, buyerTermsVersion: true, paidAt: true, shippingAddress: true, buyer: { select: { name: true, email: true } },
      subOrders: { orderBy: { id: "asc" }, include: { seller: { select: { displayName: true } }, lines: { orderBy: { id: "asc" }, include: { booking: true } } } },
      cases: { orderBy: { createdAt: "asc" }, select: { kind: true, createdAt: true, messages: { where: { adminOnly: false }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { authorRole: true, body: true, createdAt: true } } } },
    },
  });
  // A buyer accepts each version once, so it may have been with an earlier order.
  const accepted = order.buyerTermsVersion === null ? null : await tx.marketDocumentAcceptance.findFirst({
    where: { userId: order.buyerId, sellerId: null, document: { kind: "BUYER_TERMS", version: order.buyerTermsVersion } }, orderBy: { acceptedAt: "desc" },
    select: { orderId: true, acceptedAt: true, ip: true, document: { select: { title: true, version: true } } },
  });
  return {
    buyer: order.buyer, paidAt: order.paidAt, shippingAddress: order.shippingAddress,
    terms: accepted ? { ...accepted.document, acceptedAt: accepted.acceptedAt, ip: accepted.orderId === a.orderId ? accepted.ip : null } : null,
    parts: order.subOrders.map((s) => ({
      shop: s.seller.displayName, items: s.lines.map((l) => ({ title: l.titleSnapshot, quantity: l.quantity, paidCents: l.grossCents - l.discountCents })),
      shippedAt: s.shippedAt, carrier: s.carrier, trackingNumber: s.trackingNumber, deliveredAt: s.deliveredAt, deliveredBy: s.deliveredBy, sellerText: a.draft.seller[s.id]?.text ?? null,
    })),
    booking: order.subOrders.flatMap((s) => s.lines.flatMap((l) => (l.booking ? [l.booking] : [])))[0] ?? null,
    cases: order.cases.map((c) => ({ kind: c.kind, createdAt: c.createdAt, messages: c.messages.map((m) => ({ by: m.authorRole, body: m.body, at: m.createdAt })) })),
  };
}
