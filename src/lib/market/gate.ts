import type { GetServerSidePropsContext, NextApiRequest, NextApiResponse } from "next";
import { isMarketEnabled } from "./flags";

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
