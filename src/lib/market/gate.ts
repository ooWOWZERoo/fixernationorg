import type { GetServerSidePropsContext, NextApiRequest, NextApiResponse } from "next";
import { isBookingEnabled, isCheckoutEnabled, isMarketEnabled } from "./flags";
import { isRehearsalActive } from "./rehearsal";

/** For getServerSideProps: `const gate = await marketGate(ctx); if (gate) return gate;` */
export async function marketGate(_ctx?: GetServerSidePropsContext): Promise<{ notFound: true } | null> {
  return (await isMarketEnabled()) ? null : { notFound: true };
}

/** For /api/market/* handlers. Sends a 404 and returns false while the marketplace is off. */
export async function requireMarketApi(_req: NextApiRequest, res: NextApiResponse): Promise<boolean> {
  if (await isMarketEnabled()) return true;
  res.status(404).json({ error: "Not found" });
  return false;
}

/** Rehearsal opens the way in, not the checkout: requireRehearsal() decides who gets further. */
const canReachCheckout = async (): Promise<boolean> => (await isCheckoutEnabled()) || (await isRehearsalActive());

/** The cart and checkout pages. They don't exist until checkout is open, or being rehearsed. */
export async function checkoutGate(): Promise<{ notFound: true } | null> {
  return (await canReachCheckout()) ? null : { notFound: true };
}

export async function requireCheckoutApi(_req: NextApiRequest, res: NextApiResponse): Promise<boolean> {
  if (await canReachCheckout()) return true;
  res.status(404).json({ error: "Not found" });
  return false;
}

/** Booking has its own switch, on top of the marketplace one. */
export async function requireBookingApi(_req: NextApiRequest, res: NextApiResponse): Promise<boolean> {
  if (await isBookingEnabled()) return true;
  res.status(404).json({ error: "Not found" });
  return false;
}
