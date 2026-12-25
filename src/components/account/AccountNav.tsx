import Link from "next/link";
import { useMemberWorkspace } from "@/components/layout/MemberWorkspace";
import { useRouter } from "next/router";
import { useSession } from "next-auth/react";
import { useEffect, useRef, useState } from "react";
import { useMarketNav } from "@/hooks/useMarketNav";
import { activeGroupId, isLinkActive, navGroups, type NavGroupId } from "@/lib/account-nav";

// Small stroke icons, always shown next to the word and hidden from screen readers.
const ICONS: Record<string, React.ReactNode> = {
  home: <path d="M3 11l9-8 9 8M5 10v10h5v-6h4v6h5V10" />,
  target: (<><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="5" /><circle cx="12" cy="12" r="1" /></>),
  list: <path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" />,
  route: (<><circle cx="6" cy="19" r="2" /><circle cx="18" cy="5" r="2" /><path d="M8 19h8a3.5 3.5 0 000-7H8a3.5 3.5 0 010-7h8" /></>),
  flag: <path d="M5 21V4M5 4h11l-2 4 2 4H5" />,
  check: (<><circle cx="12" cy="12" r="9" /><path d="M8 12l3 3 5-6" /></>),
  pencil: <path d="M4 20h4L19 9l-4-4L4 16v4zM13 7l4 4" />,
  chart: <path d="M4 20h16M7 20v-6M12 20V6M17 20v-10" />,
  user: (<><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0116 0" /></>),
  gear: (<><circle cx="12" cy="12" r="3" /><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2" /></>),
  lock: (<><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 018 0v4" /></>),
  card: (<><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 10h18" /></>),
  star: <path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z" />,
  briefcase: (<><rect x="3" y="7" width="18" height="13" rx="2" /><path d="M9 7V5a1 1 0 011-1h4a1 1 0 011 1v2M3 13h18" /></>),
  people: (<><circle cx="9" cy="8" r="3" /><path d="M3 20a6 6 0 0112 0" /><circle cx="17" cy="9" r="2.5" /><path d="M17 14a5 5 0 014 5" /></>),
  megaphone: <path d="M3 11v2a1 1 0 001 1h2l7 4V6L6 10H4a1 1 0 00-1 1zM17 9a4 4 0 010 6" />,
  badge: (<><circle cx="12" cy="9" r="6" /><path d="M8.5 14L7 22l5-3 5 3-1.5-8" /></>),
  folder: <path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z" />,
  share: (<><circle cx="6" cy="12" r="2.5" /><circle cx="18" cy="6" r="2.5" /><circle cx="18" cy="18" r="2.5" /><path d="M8.2 11l7.6-4M8.2 13l7.6 4" /></>),
  store: <path d="M4 10v10h16V10M3 10l2-6h14l2 6zM10 20v-5h4v5" />,
  calendar: (<><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18M8 3v4M16 3v4" /></>),
  box: <path d="M21 8l-9-5-9 5v8l9 5 9-5zM3 8l9 5 9-5M12 13v8" />,
  coin: (<><circle cx="12" cy="12" r="9" /><path d="M14.5 9.5c-.5-1-1.5-1.5-2.5-1.5-1.4 0-2.5.7-2.5 1.8 0 2.7 5 1.2 5 3.9 0 1.1-1.1 1.8-2.5 1.8-1 0-2-.5-2.5-1.5M12 6v2M12 16v2" /></>),
};

function Icon({ name }: { name: string }) {
  if (name === "brain") {
    return <span aria-hidden="true" className="text-base leading-none">🧠</span>;
  }
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="h-4 w-4 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {ICONS[name]}
    </svg>
  );
}

// Two tiers: pick a section, then see only that section's pages. The section
// opens on the page you are on, so "where am I" is always on screen.
export function AccountNav() {
  const { data: session } = useSession();
  const router = useRouter();
  const role = session?.user?.role ?? "CONSUMER";
  const inWorkspace = useMemberWorkspace();
  const market = useMarketNav();
  const groups = navGroups(role, { seller: market.seller, marketOrders: market.orders, marketCases: market.cases, bookings: market.bookings });
  const currentGroup = activeGroupId(groups, router.pathname);

  const [picked, setPicked] = useState<NavGroupId | null>(null);
  // Moving to another page puts the choice back to that page's own section.
  useEffect(() => setPicked(null), [router.pathname]);

  const shown = groups.find((g) => g.id === (picked ?? currentGroup)) ?? groups[0];

  const activeRef = useRef<HTMLAnchorElement | null>(null);
  useEffect(() => {
    // On a phone the row scrolls sideways; bring the current page into view.
    activeRef.current?.scrollIntoView({ inline: "center", block: "nearest" });
  }, [router.pathname, shown.id]);

  const workspace = shown.id === "journey"
    ? { title: "Living the Fixer Life™", subtitle: "You Are the Fixer. Every positive step matters." }
    : shown.id === "business"
      ? { title: "Service Provider", subtitle: "Even Fixers Need Fixers." }
      : shown.id === "ambassador"
        ? { title: "Brand Ambassador", subtitle: "Make positivity contagious." }
        : shown.id === "affiliate"
          ? { title: "Affiliate", subtitle: "Help grow the Nation." }
          : shown.id === "seller"
            ? { title: "Seller", subtitle: "Your shop on Fixer Market." }
          : { title: "Your account", subtitle: "Your preferences, profile and security." };

  if (inWorkspace) {
    // Preserve the full live section navigation as contextual secondary tabs,
    // while the shared left navigation supplies the top-level destinations.
    if (router.pathname === "/tune-your-brain") return null;
    return <div className="mb-5 min-w-0"><nav aria-label="Account sections" className="mb-3"><div className="inline-flex max-w-full flex-wrap gap-1 rounded-xl bg-cream-panel p-1">{groups.map(g=><button type="button" key={g.id} aria-pressed={g.id===shown.id} onClick={()=>setPicked(g.id)} className={`rounded-lg px-3 py-2 text-xs font-bold ${g.id===shown.id ? "bg-navy text-white" : "text-navy hover:bg-white"}`}>{g.label}</button>)}</div></nav><nav aria-label={shown.label + " pages"}>
      <ul className="flex gap-2 overflow-x-auto pb-1 md:flex-wrap md:overflow-visible">{shown.links.map(l => {
        const active = isLinkActive(l.href, router.pathname);
        return <li key={l.href} className="shrink-0"><Link ref={active ? activeRef : undefined} href={l.href} aria-current={active ? "page" : undefined} className={`inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-xs font-semibold no-underline ${active ? "border-forest bg-forest text-white" : "border-navy/10 bg-white text-navy hover:border-forest/50"}`}><Icon name={l.icon}/>{l.label}</Link></li>;
      })}</ul>
    </nav></div>;
  }

  return (
    <div className="mb-6 rounded-2xl border border-navy/10 bg-white shadow-[0_10px_28px_-24px_rgba(20,40,56,0.4)]" data-v62-member-workspace>
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-t-2xl bg-gradient-to-br from-navy-dark via-navy to-[#34574c] px-5 py-5 text-white sm:px-6">
        <div>
          <p className="font-display text-2xl font-normal leading-tight text-white sm:text-3xl">{workspace.title}</p>
          <p className="mt-1 text-sm leading-relaxed text-white/90">{workspace.subtitle}</p>
        </div>
        <Link href="/dashboard" className="rounded-lg border border-white/40 px-3 py-2 text-sm font-semibold text-white no-underline hover:bg-white/10 hover:text-white focus-visible:outline-white">Dashboard</Link>
      </div>
      <div className="px-4 py-4 sm:px-5">
      <nav aria-label="Account sections">
        <div className="inline-flex max-w-full flex-wrap gap-1 rounded-xl bg-cream-panel p-1">
          {groups.map((g) => {
            const on = g.id === shown.id;
            return (
              <button
                key={g.id}
                type="button"
                aria-pressed={on}
                onClick={() => setPicked(g.id)}
                className={`rounded-lg px-4 py-2 text-sm font-bold transition-colors ${
                  on ? "bg-navy text-white shadow-sm" : "text-ink-soft hover:text-navy"
                }`}
              >
                {g.label}
              </button>
            );
          })}
        </div>
      </nav>

      <nav aria-label={`${shown.label} pages`} className="mt-4">
        <ul className="flex gap-2 overflow-x-auto pb-1 [mask-image:linear-gradient(to_right,black_calc(100%-28px),transparent)] md:flex-wrap md:overflow-visible md:[mask-image:none]">
          {shown.links.map((l) => {
            const active = isLinkActive(l.href, router.pathname);
            return (
              <li key={l.href} className="shrink-0">
                <Link
                  ref={active ? activeRef : undefined}
                  href={l.href}
                  aria-current={active ? "page" : undefined}
                  className={`inline-flex items-center gap-2 whitespace-nowrap rounded-xl border px-3.5 py-2 text-sm font-semibold no-underline transition-colors ${
                    active
                      ? "border-navy bg-navy text-white shadow-[inset_0_-3px_0_0_#F2A93C]"
                      : "border-navy/10 bg-white text-ink-soft hover:border-navy/30 hover:text-navy"
                  }`}
                >
                  <Icon name={l.icon} />
                  {l.label}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
      </div>
    </div>
  );
}
