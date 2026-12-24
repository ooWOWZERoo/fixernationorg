import type { StripeKeyMode } from "./gateway/guards";
import { isConnectNotEnabled, stripeKeyMode } from "./gateway/guards";
import { getStripe } from "@/lib/stripe";

export type ProbeState = "unchecked" | "enabled" | "not_enabled" | "unknown";

export interface StaticReadiness {
  keyMode: StripeKeyMode;
  webhookSecretPresent: boolean;
}

export interface ProbeResult {
  connect: ProbeState;
  tax: ProbeState;
}

/** Booleans and a mode name only. Nothing secret leaves this function. */
export function staticReadiness(): StaticReadiness {
  return {
    keyMode: stripeKeyMode(process.env.STRIPE_SECRET_KEY),
    webhookSecretPresent: !!process.env.STRIPE_WEBHOOK_SECRET,
  };
}

/** Read-only Stripe calls. Anything unexpected is reported as "unknown", never thrown. */
export async function runReadinessProbes(): Promise<ProbeResult> {
  let stripe;
  try {
    stripe = getStripe();
  } catch {
    return { connect: "unknown", tax: "unknown" };
  }

  let connect: ProbeState = "unknown";
  try {
    await stripe.accounts.list({ limit: 1 });
    connect = "enabled";
  } catch (err) {
    connect = isConnectNotEnabled(err) ? "not_enabled" : "unknown";
  }

  let tax: ProbeState = "unknown";
  try {
    if (typeof stripe.tax?.settings?.retrieve === "function") {
      const settings = await stripe.tax.settings.retrieve();
      tax = settings.status === "active" ? "enabled" : "not_enabled";
    }
  } catch {
    tax = "unknown";
  }

  return { connect, tax };
}
