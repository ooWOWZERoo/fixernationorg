import { CartLink } from "@/components/cart/CartLink";
import Link from "next/link";
import { useRouter } from "next/router";
import { useSession, signOut } from "next-auth/react";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { navGroups, isLinkActive } from "@/lib/account-nav";
import { useMarketNav } from "@/hooks/useMarketNav";
import { useSiteLogoUrl } from "@/hooks/useSiteLogoUrl";
import { SiteFooter } from "./SiteFooter";

export const MemberWorkspaceContext = createContext(false);
export const useMemberWorkspace = () => useContext(MemberWorkspaceContext);

const within = (pathname: string, base: string) => pathname === base || pathname.startsWith(base + "/");
export function isWorkspaceRoute(pathname: string) {
  return pathname === "/dashboard" || ["/account", "/network", "/tune-your-brain", "/issues", "/morning-boost", "/challenges", "/pathways"].some(base => within(pathname, base));
}

type WorkspaceLink = { href: string; label: string; icon: string; matches?: string[] };
type WorkspaceGroup = { label: string; links: WorkspaceLink[] };
const DAILY: WorkspaceGroup = { label: "Your daily practice", links: [
  { href: "/account/home", label: "My Home", icon: "⌂" },
  { href: "/account/home?view=journey", label: "My Journey", icon: "◎", matches: ["/account/my-plan", "/account/focus", "/account/actions", "/account/checkin", "/account/reflections"] },
  { href: "/issues", label: "Issues & Answers", icon: "?" },
  { href: "/tune-your-brain", label: "Brain Builder", icon: "✳" },
  { href: "/morning-boost", label: "Morning Boost", icon: "☀" },
]};
const GROW: WorkspaceGroup = { label: "Grow & connect", links: [
  { href: "/account/challenges", label: "Challenges & Pathways", icon: "↗", matches: ["/account/challenges", "/account/pathways", "/challenges", "/pathways"] },
  { href: "/network", label: "FN Network", icon: "♧" },
  { href: "/account/progress", label: "My Progress", icon: "▥", matches: ["/account/progress", "/account/points"] },
]};
const ACCOUNT: WorkspaceGroup = { label: "Your account", links: [
  { href: "/account", label: "Account & membership", icon: "⚙", matches: ["/account", "/account/profile", "/account/security", "/account/billing", "/account/book-orders"] },
]};

export function MemberWorkspace({ children }: { children: ReactNode }) {
  const { data: session } = useSession();
  const router = useRouter();
  const logoUrl = useSiteLogoUrl();
  const market = useMarketNav();
  const [open, setOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  useEffect(() => {setOpen(false);setProfileOpen(false)}, [router.asPath]);
  useEffect(() => {
    if (!open && !profileOpen) return;
    const listener = (event: KeyboardEvent) => { if (event.key === "Escape") {setOpen(false);setProfileOpen(false)}; };
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, [open,profileOpen]);
  const role = session?.user?.role ?? "CONSUMER";
  const staff = session?.user?.adminRole ?? "NONE";
  const member = ["MEMBER", "PROVIDER", "AMBASSADOR"].includes(role);
  const partner = navGroups(role).find(group => ["business","ambassador","affiliate"].includes(group.id));
  const partnerName = role === "PROVIDER" ? "Service Provider" : role === "AMBASSADOR" ? "Brand Ambassador" : "Affiliate";
  const groups: WorkspaceGroup[] = [];
  if (partner) {
    groups.push({ label: "Your partner tools", links: [
      { href: "/dashboard", label: partnerName + " dashboard", icon: "⌂" },
      ...partner.links.map(link => ({ href: link.href, label: link.label, icon: link.icon === "coin" ? "$" : "›" })),
      ...(role === "PROVIDER" ? [{href:"/account/business?view=directory",label:"Directory presence",icon:"▤"}] : role === "AMBASSADOR" ? [{href:"/ambassadors",label:"Directory presence",icon:"▤"}] : role === "AFFILIATE" ? [{href:"/account/affiliate?view=referrals",label:"Referrals",icon:"↗"},{href:"/account/affiliate?view=materials",label:"Promotional materials",icon:"▤"}] : []),
    ]});
  } else {
    groups.push({ label: "Your overview", links: [{ href: "/dashboard", label: "Dashboard", icon: "⌂" }] });
  }
  if (member) groups.push(DAILY, GROW);
  if (member) groups.push({label:"Explore Fixer Nation",links:[{href:"/books",label:"Books",icon:"▤"},{href:"/blog",label:"Insights",icon:"▤"},{href:"/resources",label:"Member library",icon:"▤"},{href:"/events",label:"Events",icon:"↗"},{href:"/ask-the-fixer",label:"Ask The Fixer",icon:"?"}]});
  if (market.seller || market.orders || market.bookings) groups.push({label:"Fixer Market",links:[
    ...(market.orders ? [{href:"/account/market-orders",label:"Market orders",icon:"▤"}] : []),
    ...(market.bookings ? [{href:"/account/bookings",label:"Bookings",icon:"▤"}] : []),
    ...(market.seller ? [{href:"/account/seller",label:"Seller",icon:"▤"}] : []),
  ]});
  groups.push(ACCOUNT);
  const active = (link: WorkspaceLink) => {
    const [path,query] = link.href.split("?");
    if (query && router.pathname===path) return router.query.view === new URLSearchParams(query).get("view");
    if (!query && router.pathname===path && ["journey","directory","referrals","materials"].includes(String(router.query.view))) return false;
    return (link.matches ?? [link.href]).some(base => isLinkActive(base, router.pathname));
  };
  // Prefer the most specific link. Provider profile must not highlight its materials child.
  const activeLinks = groups.flatMap(g => g.links).filter(active);
  const current = activeLinks.sort((a,b) => b.href.length - a.href.length)[0];
  const title = current?.label ?? "Your workspace";
  const tagline = role === "PROVIDER" ? "Even Fixers Need Fixers." : role === "AMBASSADOR" ? "Make positivity contagious." : role === "AFFILIATE" ? "Help grow the Nation." : "Living the Fixer Life™";
  const name = session?.user?.name?.trim() || session?.user?.email || "Your account";
  const initials = name.split(/[\s@._-]+/).filter(Boolean).slice(0,2).map(x=>x[0]?.toUpperCase()).join("");
  const sidebar = <div className="flex min-h-full flex-col gap-5 px-4 py-6">
    <Link href={member ? "/account/home" : "/dashboard"} className="block rounded-lg px-2 text-white no-underline hover:text-white">
      {logoUrl ? <img src={logoUrl} alt="Fixer Nation" className="w-full max-w-44 rounded-lg bg-white p-2" /> : <span className="font-extrabold tracking-wide">FIXER <span className="text-amber">NATION</span></span>}
      <span className="mt-2 block text-[10px] font-bold uppercase tracking-widest text-white/70">{partner ? partnerName + " workspace" : "Your personal health club"}</span><span className="mt-2 block text-xs text-white/85">{tagline}</span>
    </Link>
    {groups.map(group => <nav key={group.label} aria-label={group.label}>
      <p className="mb-2 px-3 text-[10px] font-bold uppercase tracking-[0.15em] text-white/55">{group.label}</p>
      <ul className="space-y-1">{group.links.map(link => <li key={link.href}><Link href={link.href} aria-current={current?.href === link.href ? "page" : undefined} className={`flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-semibold no-underline transition-colors focus-visible:outline-amber ${current?.href === link.href ? "border-l-4 border-amber bg-white/15 text-white" : "text-white/80 hover:bg-white/10 hover:text-white"}`}><span aria-hidden="true" className="w-4 shrink-0 text-center text-amber">{link.icon}</span>{link.label}</Link></li>)}</ul>
    </nav>)}
    <div className="mt-auto space-y-3 border-t border-white/15 px-3 pt-5">
      <p className="font-display text-lg font-normal leading-snug text-white">You Are the Fixer.</p>
      {member && partner && <Link href="/account/home" className="block text-sm font-semibold text-white/90 hover:text-amber">My personal health club →</Link>}
      <Link href="/" className="block text-sm font-semibold text-white/80 hover:text-amber">← Back to website</Link>
      {(staff === "ADMIN" || staff === "SUPER_ADMIN") && <Link href="/admin" className="block text-sm font-semibold text-white/80 hover:text-amber">Organization management →</Link>}
      <button type="button" onClick={() => signOut({callbackUrl:"/"})} className="block text-sm font-semibold text-white/80 hover:text-amber">Sign out</button>
    </div>
  </div>;
  return <MemberWorkspaceContext.Provider value={true}>
    <div data-v62-member-shell data-v62-member-workspace className="flex min-h-screen bg-[#f5f4ee]">
      <aside id="member-workspace-desktop" className="hidden w-[248px] shrink-0 bg-navy-dark lg:block"><div className="sticky top-0 max-h-screen overflow-y-auto">{sidebar}</div></aside>
      {open && <><button type="button" aria-label="Close workspace navigation" onClick={()=>setOpen(false)} className="fixed inset-0 z-40 bg-black/50 lg:hidden"/><aside id="member-workspace-mobile" className="fixed inset-y-0 left-0 z-50 w-[248px] overflow-y-auto bg-navy-dark shadow-xl lg:hidden">{sidebar}</aside></>}
      <div className="min-w-0 flex-1">
        <header className="flex min-h-[66px] flex-wrap items-center justify-between gap-3 border-b border-navy/10 bg-white px-4 py-3 sm:px-8">
          <div className="flex items-center gap-3"><button type="button" onClick={()=>setOpen(v=>!v)} aria-expanded={open} aria-controls={open ? "member-workspace-mobile" : undefined} className="rounded-lg border border-navy/15 px-3 py-2 text-sm font-bold text-navy lg:hidden">☰ Menu</button><span className="text-sm font-bold text-navy">{title}</span></div>
          <div className="flex items-center gap-2"><CartLink /><div className="relative"><button type="button" aria-expanded={profileOpen} aria-controls={profileOpen ? "workspace-profile-menu" : undefined} onClick={()=>setProfileOpen(v=>!v)} className="flex min-w-0 items-center gap-2 text-xs font-semibold text-navy"><span className="hidden max-w-40 truncate sm:block">{name}</span><span className="hidden text-ink-soft sm:inline">{partner ? partnerName : member ? "Member" : "Account"}</span><span className="flex h-9 w-9 items-center justify-center rounded-full bg-forest text-xs font-bold text-white">{initials || "FN"}</span><span className="sr-only">Account menu</span></button>{profileOpen&&<div id="workspace-profile-menu" className="absolute right-0 top-full z-30 mt-2 w-56 rounded-xl border border-navy/10 bg-white p-2 shadow-xl">{[{href:"/account/profile",label:"My Profile"},...(member?[{href:"/account/home",label:"My Journey"}]:[]),{href:"/dashboard",label:"Dashboard"},{href:"/account",label:"Account Settings"},{href:"/account/billing",label:"Billing"},...(partner?[{href:partner.links[0].href,label:partnerName+" profile"}]:[]),...(staff==="ADMIN"||staff==="SUPER_ADMIN"?[{href:"/admin",label:"Admin"}]:[])].map(l=><Link key={l.href} href={l.href} className="block rounded-lg px-3 py-2 text-sm font-semibold text-navy no-underline hover:bg-cream-panel">{l.label}</Link>)}<button type="button" onClick={()=>signOut({callbackUrl:"/"})} className="w-full rounded-lg px-3 py-2 text-left text-sm font-semibold text-navy hover:bg-cream-panel">Sign out</button></div>}</div></div>
        </header>
        <main className="w-full min-w-0 flex-1">{children}</main>
        <footer className="w-full border-t border-navy/10 px-5 py-5 text-xs leading-relaxed text-ink-soft sm:px-8"><span className="font-bold text-navy">Fixer Nation</span> · The Health Club for Your Mind, Body &amp; Soul™ <Link href="/contact" className="ml-3 underline">Contact</Link> <Link href="/privacy" className="ml-3 underline">Privacy</Link> <Link href="/terms" className="ml-3 underline">Terms</Link></footer>
        <details className="border-t border-navy/10"><summary className="cursor-pointer px-5 py-3 text-xs font-bold text-navy sm:px-8">Explore all website links</summary><SiteFooter/></details>
      </div>
    </div>
  </MemberWorkspaceContext.Provider>;
}

