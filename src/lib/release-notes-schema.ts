import { z } from "zod";
import { RELEASE_NOTE_AUDIENCES, isValidVideoKey } from "@/lib/release-notes";

// Empty or whitespace-only strings are stored as null.
const optionalText = (max: number) =>
  z
    .string()
    .max(max)
    .nullable()
    .optional()
    .transform((v) => (v === undefined ? undefined : v === null || v.trim() === "" ? null : v.trim()));

const sectionText = optionalText(20000);

export const releaseNoteFieldsSchema = z.object({
  title: z.string().trim().min(1).max(200),
  slug: z
    .string()
    .trim()
    .max(120)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Lowercase letters, numbers, and single hyphens only."),
  summary: optionalText(2000),
  audience: z.enum(RELEASE_NOTE_AUDIENCES),
  whatsNew: sectionText,
  whatChanged: sectionText,
  whatWeFixed: sectionText,
  goodToKnow: sectionText,
  whereToFind: sectionText,
  videoKey: z
    .string()
    .nullable()
    .optional()
    .transform((v) => (v === undefined ? undefined : v === null || v.trim() === "" ? null : v.trim()))
    .refine((v) => v == null || isValidVideoKey(v), { message: "Unknown how-to video." }),
});

export const releaseNoteCreateSchema = releaseNoteFieldsSchema.partial({ slug: true, audience: true });
export const releaseNoteUpdateSchema = releaseNoteFieldsSchema.partial();

export function isPrismaError(err: unknown, code: string): boolean {
  return err != null && typeof err === "object" && "code" in err && (err as { code: string }).code === code;
}
