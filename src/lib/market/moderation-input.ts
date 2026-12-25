// What the admin moderation and category requests may contain. Uses only zod and the pure rules.
import { z } from "zod";
import { MAX_CATEGORY_NAME } from "./category-rules";
import { MODERATION_STATUSES, REASON_MAX } from "./moderation-rules";

export const queueQuerySchema = z.object({
  status: z.enum(MODERATION_STATUSES).default("PENDING_REVIEW"),
  q: z.string().trim().max(120).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});

const reason = (what: string) => z.string().trim().min(1, "Write " + what + " so the seller knows what to do next.").max(REASON_MAX, "Keep it to " + REASON_MAX + " characters.");

export const decisionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("approve") }).strict(),
  z.object({ action: z.literal("reject"), reason: reason("a reason") }).strict(),
  z.object({ action: z.literal("unpublish"), reason: reason("a reason") }).strict(),
  z.object({ action: z.literal("reinstate") }).strict(),
]);

const ref = z.string().min(1).max(64);
const name = z.string().trim().min(1, "Enter a name for the category.").max(MAX_CATEGORY_NAME, "Keep the name to " + MAX_CATEGORY_NAME + " characters.");
const fields = {
  name,
  slug: z.string().trim().min(1).max(60),
  parentId: ref.nullable(),
  active: z.boolean(),
  taxCode: z.string().trim().min(1).max(40).nullable(),
  requiresCredential: z.array(z.enum(["LICENSE", "INSURANCE"])).max(2).nullable(),
};

export const createCategorySchema = z
  .object({ name: fields.name, slug: fields.slug.optional(), parentId: fields.parentId.optional(), active: fields.active.optional(), taxCode: fields.taxCode.optional(), requiresCredential: fields.requiresCredential.optional() })
  .strict();

export const updateCategorySchema = z
  .object(fields)
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, "Nothing to change.");

export const reorderSchema = z.object({ parentId: ref.nullable(), ids: z.array(ref).min(1).max(500) }).strict();
