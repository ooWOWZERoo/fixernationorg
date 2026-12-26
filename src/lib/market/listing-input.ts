import { z } from "zod";
import {
  LISTING_TYPES, MAX_LISTING_PRICE_CENTS, MAX_LISTING_TITLE, MAX_MEDIA_PER_LISTING, MAX_VARIANTS_PER_LISTING, MIN_LISTING_PRICE_CENTS, mediaUrlProblem, stockProblem,
} from "./listing-rules";
import { RETURN_LIMITS, RETURN_SHIPPING_PAYERS, type ReturnColumns } from "./return-terms";
import { checkPlainText } from "./review-core";

const price = z
  .number()
  .int("Use a whole number of cents.")
  .min(MIN_LISTING_PRICE_CENTS, "The price must be at least $1.00.")
  .max(MAX_LISTING_PRICE_CENTS, "The price can't be more than $10,000.00.");
const wholeNumber = z.number().int("Use a whole number.").min(0, "Use zero or more.").max(1_000_000);
const note = z.string().trim().max(5000).nullable().default(null);
const ref = z.string().min(1).max(64);

/** reservedQty is left out on purpose: it only changes through reservations. */
export const variantSchema = z
  .object({
    id: ref.optional(),
    label: z.string().trim().min(1, "Enter a name for this option.").max(120),
    sku: z.string().trim().min(1).max(64).nullable().default(null),
    priceCents: price.nullable().default(null),
    stockQty: wholeNumber.nullable().default(null),
    active: z.boolean().default(true),
  })
  .strict();

export const serviceDetailSchema = z
  .object({
    durationMinutes: wholeNumber.min(1, "Enter how long the service takes."),
    depositBps: z.number().int().min(0).max(10_000, "The deposit can't be more than 100%."),
    cancelFreeHours: wholeNumber.nullable().default(null),
    cancelPolicyNote: note,
    leadTimeHours: wholeNumber,
    licenseNote: note,
    insuranceNote: note,
    serviceAreaNote: note,
  })
  .strict();

/** The seller's own return terms. With returns off, only the note is kept. */
export const returnsSchema = z
  .object({
    accepted: z.boolean(),
    windowDays: wholeNumber.min(1, "Give buyers at least 1 day to return it.").max(RETURN_LIMITS.windowDays, "The return window can't be more than " + RETURN_LIMITS.windowDays + " days.").nullable().default(null),
    shippingPaidBy: z.enum(RETURN_SHIPPING_PAYERS).nullable().default(null),
    restockingFeeBps: z.number().int().min(0).max(RETURN_LIMITS.restockingFeeBps, "The restocking fee can't be more than " + RETURN_LIMITS.restockingFeeBps / 100 + "%.").nullable().default(null),
    note: z.string().nullable().default(null).transform((value, ctx) => {
      if (value === null || value.trim() === "") return null;
      const checked = checkPlainText(value, "return note", { min: 1, max: RETURN_LIMITS.note });
      if (checked.ok) return checked.text;
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: checked.message });
      return z.NEVER;
    }),
  })
  .strict()
  .superRefine((v, ctx) => {
    const issue = (path: string, message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message });
    if (!v.accepted) {
      if (v.windowDays !== null || v.shippingPaidBy !== null || v.restockingFeeBps !== null) issue("accepted", "Leave the return details out when you don't take returns.");
      return;
    }
    if (v.windowDays === null) issue("windowDays", "Say how many days a buyer has to return it.");
    if (v.shippingPaidBy === null) issue("shippingPaidBy", "Say who pays for return shipping.");
  });

/** Pass isPreview() from scripts/preview-safety.cjs. */
export function mediaSchema(opts: { preview: boolean }) {
  return z
    .object({
      kind: z.enum(["IMAGE", "VIDEO"]),
      url: z.string().trim().max(2000).superRefine((value, ctx) => {
        const problem = mediaUrlProblem(value, opts);
        if (problem) ctx.addIssue({ code: z.ZodIssueCode.custom, message: problem });
      }),
    })
    .strict();
}

/** The content of one listing. Status, seller, slug and review fields are never accepted from a request. */
export function listingSchema(opts: { preview: boolean }) {
  return z
    .object({
      type: z.enum(LISTING_TYPES),
      title: z.string().trim().min(1, "Enter a title.").max(MAX_LISTING_TITLE, "Keep the title to " + MAX_LISTING_TITLE + " characters."),
      description: z.string().trim().min(1, "Enter a description.").max(20_000),
      categoryId: ref,
      taxCode: z.string().trim().min(1).max(64).nullable().default(null),
      priceCents: price,
      handlingDays: wholeNumber.max(365).nullable().default(null),
      shippingProfileId: ref.nullable().default(null),
      variants: z.array(variantSchema).max(MAX_VARIANTS_PER_LISTING, "A listing can have up to " + MAX_VARIANTS_PER_LISTING + " options.").default([]),
      media: z.array(mediaSchema(opts)).max(MAX_MEDIA_PER_LISTING, "A listing can have up to " + MAX_MEDIA_PER_LISTING + " pictures.").default([]),
      service: serviceDetailSchema.nullable().default(null),
      returns: returnsSchema.nullable().default(null),
    })
    .strict()
    .superRefine((v, ctx) => {
      v.variants.forEach((variant, i) => {
        const problem = stockProblem(v.type, variant.stockQty);
        if (problem) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["variants", i, "stockQty"], message: problem });
      });
      if (v.service && v.type !== "SERVICE") {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["service"], message: "Only services have booking details." });
      }
      if (v.returns && v.type === "SERVICE") {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["returns"], message: "Services don't have return terms. The cancellation rules count instead." });
      }
    });
}

/** The listing's columns for these return terms. Always all five, so nothing from an earlier save is left behind. */
export function returnColumns(input: ListingInput): ReturnColumns {
  const r = input.type === "SERVICE" ? null : input.returns;
  return {
    returnsAccepted: r?.accepted ?? null, returnWindowDays: r?.windowDays ?? null, returnShippingPaidBy: r?.shippingPaidBy ?? null,
    restockingFeeBps: r?.restockingFeeBps ?? null, returnNote: r?.note ?? null,
  };
}

export type ListingInput = z.infer<ReturnType<typeof listingSchema>>;
