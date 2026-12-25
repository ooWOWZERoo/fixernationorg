import { z } from "zod";
import { MAX_AMOUNT_CENTS } from "./money";

const cents = z.number().int("Use a whole number of cents.").min(0, "Use zero or more.").max(MAX_AMOUNT_CENTS, "That amount is too large.");

/** One shipping profile. Rates are cents, and shipping is US only. */
export const shippingProfileSchema = z
  .object({
    name: z.string().trim().min(1, "Enter a name for this profile.").max(80, "Keep the name to 80 characters."),
    flatRateCents: cents,
    freeOverCents: cents.min(1, "Leave this blank if shipping is never free.").nullable().default(null),
    handlingDays: z.number().int("Use a whole number of days.").min(0, "Use zero or more.").max(365, "That's more than a year."),
    shipFromZip: z.string().trim().regex(/^\d{5}$/, "Enter a 5-digit US ZIP code."),
  })
  .strict();

export type ShippingProfileInput = z.infer<typeof shippingProfileSchema>;
