import { z } from "zod";

/**
 * Validated environment variables.
 * Required-for-Stage-0 vars throw on missing; later-phase vars are optional stubs.
 * Throws at startup in production when required vars are absent.
 */
const serverSchema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),

  // ── Required: Stage 0 ──────────────────────────────────────────────────────
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  AUTH_SECRET: z.string().min(32, "AUTH_SECRET must be at least 32 chars"),
  CRON_SECRET: z.string().min(16, "CRON_SECRET is required"),
  DESIGN_PREVIEW_PASSWORD: z.string().optional(),

  // ── Required: Phase 1 (stubs until then) ───────────────────────────────────
  STRIPE_SECRET_KEY: z.string().optional(),
  STRIPE_WEBHOOK_SECRET: z.string().optional(),

  // Second lock on the marketplace in production. Only "1" unlocks it. Any other
  // value counts as unset, so a typo keeps it locked instead of stopping the site.
  FNO_MARKET_PROD_UNLOCK: z.literal("1").optional().catch(undefined),

});

const clientSchema = z.object({
  NEXT_PUBLIC_APP_URL: z
    .string()
    .url()
    .default("http://localhost:3000"),
});

function buildEnv() {
  if (typeof window !== "undefined") {
    return clientSchema.parse({
      NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL,
    }) as z.infer<typeof serverSchema> & z.infer<typeof clientSchema>;
  }

  const schema = process.env.VERCEL_ENV === "preview"
    ? serverSchema.extend({ CRON_SECRET: z.string().min(16).optional() })
    : serverSchema;
  const server = schema.safeParse(process.env);
  if (!server.success && process.env.NODE_ENV === "production") {
    const errors = server.error.flatten().fieldErrors;
    console.error("[env] Invalid server environment:", errors);
    throw new Error("[env] Invalid server environment — check .env");
  }

  const client = clientSchema.parse({
    NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL,
  });

  return { ...(server.data ?? {}), ...client } as z.infer<typeof serverSchema> &
    z.infer<typeof clientSchema>;
}

export const env = buildEnv();
