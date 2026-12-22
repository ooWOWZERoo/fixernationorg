import { useRouter } from "next/router";
import { useSession } from "next-auth/react";
import { isMember } from "@/lib/access";
import { MemberWorkspace, isWorkspaceRoute } from "./MemberWorkspace";
import { SiteHeader } from "./SiteHeader";
import { SiteFooter } from "./SiteFooter";
import { ReleaseBanner } from "@/components/release/ReleaseBanner";

interface SiteLayoutProps {
  children: React.ReactNode;
}

export function SiteLayout({ children }: SiteLayoutProps) {
  const router = useRouter();
  const { data: session, status } = useSession();
  const role = session?.user?.role;
  const accountRoute = router.pathname === "/dashboard" || router.pathname.startsWith("/account");
  const workspace = isWorkspaceRoute(router.pathname) && (accountRoute ? status !== "unauthenticated" : !!session && isMember(role ?? "", session.user.adminRole));
  if (workspace) return <><ReleaseBanner /><MemberWorkspace>{children}</MemberWorkspace></>;
  return (
    <div className="flex min-h-screen flex-col">
      <ReleaseBanner />
      <SiteHeader />
      <main className="flex-1">{children}</main>
      <SiteFooter />
    </div>
  );
}
