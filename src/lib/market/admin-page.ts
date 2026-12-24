// Server-side start for the /admin/market/* pages: the staff check, and what
// the flag banner needs. The pages never decide who may do what; the APIs do.
import type { GetServerSidePropsContext, Redirect } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { loadMarketOverview } from "./overview";

export interface MarketAdminBase {
  /** SUPER_ADMIN. Plain admins can read everything but not publish or add terms. */
  isSuper: boolean;
  market: { on: boolean; locked: boolean; environment: string };
}

export async function loadMarketAdminBase(ctx: GetServerSidePropsContext): Promise<{ redirect: Redirect } | { base: MarketAdminBase }> {
  const session = await getServerSession(ctx.req, ctx.res, authOptions);
  const role = session?.user?.adminRole;
  if (!session || (role !== "ADMIN" && role !== "SUPER_ADMIN")) {
    return { redirect: { destination: `/signin?callbackUrl=${encodeURIComponent(ctx.resolvedUrl)}`, permanent: false } };
  }
  const overview = await loadMarketOverview({ fresh: true });
  return {
    base: {
      isSuper: role === "SUPER_ADMIN",
      market: { on: overview.effective.enabled, locked: overview.flags.enabled && !overview.effective.enabled, environment: overview.environment.name },
    },
  };
}
