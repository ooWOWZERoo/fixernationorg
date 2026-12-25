import { siteOrigin } from "@/lib/site-origin";
import { approvedPreviewOrigin, isPreview } from "../../../scripts/preview-safety.cjs";

/** Where Stripe may send people back to: only this site's own https origin, and in Preview only this project's Preview host. */
export function stripeReturnOrigin(): string {
  const configured = new URL(siteOrigin());
  if (configured.protocol !== "https:") throw new Error("Stripe return links need an https site address.");
  return isPreview() ? approvedPreviewOrigin(configured.origin) : configured.origin;
}
