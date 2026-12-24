import { z } from "zod";
import { isTimeZone, slugProblem } from "./seller-rules";

const slug = z.string().trim().superRefine((value, ctx) => {
  const problem = slugProblem(value);
  if (problem) ctx.addIssue({ code: z.ZodIssueCode.custom, message: problem });
});

/** Profile fields an admin can set. Stripe and agreement fields are never accepted from a request. */
export const sellerProfileShape = {
  displayName: z.string().trim().min(1, "Enter a name.").max(120),
  slug,
  tier: z.enum(["NEW", "TRUSTED", "TOP"]),
  bio: z.string().trim().max(5000).nullable(),
  logoUrl: z.string().trim().url("Enter a full link.").max(2000).refine((v) => v.startsWith("https://"), "The link must start with https://").nullable(),
  timezone: z.string().max(64).refine(isTimeZone, "Choose a valid time zone."),
};

export const accountRefShape = {
  userId: z.string().min(1).max(64).optional(),
  email: z.string().trim().email("Enter a valid email.").max(320).optional(),
};
export const oneAccountRef = (v: { userId?: string; email?: string }) => !!v.userId !== !!v.email;
export const ONE_ACCOUNT_MESSAGE = "Give either an account id or an email.";
