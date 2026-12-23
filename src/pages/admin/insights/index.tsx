import type { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";

// "Fixer Nation Insights" in the sidebar leads here. For now the first built
// section is Real-Time Activity; this becomes the Overview in Phase 2.
export default function InsightsIndex() {
  return null;
}

export const getServerSideProps: GetServerSideProps = async (context) => {
  const session = await getServerSession(context.req, context.res, authOptions);
  if (!session || !["ADMIN", "SUPER_ADMIN"].includes(session.user.adminRole)) {
    return { redirect: { destination: `/signin?callbackUrl=${encodeURIComponent(context.resolvedUrl)}`, permanent: false } };
  }
  return { redirect: { destination: "/admin/insights/realtime", permanent: false } };
};
