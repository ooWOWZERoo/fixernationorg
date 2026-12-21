import { useState, useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/router";
import { signOut, useSession } from "next-auth/react";
import { useSiteLogoUrl } from "@/hooks/useSiteLogoUrl";
import { CommandPalette } from "@/components/dashboard/CommandPalette";
import type { PagePick } from "@/lib/command-search";

type NavItem = { href: string; label: string };
type NavGroup = { label: string; items: NavItem[] };

const STANDALONE: NavItem = { href: "/admin", label: "Dashboard" };

const NAV_GROUPS: NavGroup[] = [
  {
    label: "Member management",
    items: [
      { href: "/admin/users", label: "Users" },
    ],
  },
  {
    label: "Applications & onboarding",
    items: [
      { href: "/admin/applications", label: "Applications" },
      { href: "/admin/message-templates", label: "Message templates" },
    ],
  },
  {
    label: "CRM & contacts",
    items: [
      { href: "/admin/contacts", label: "Contacts" },
      { href: "/admin/custom-fields", label: "Custom fields" },
      { href: "/admin/lists", label: "Lists" },
    ],
  },
  {
    label: "Content Studio",
    items: [
      { href: "/admin/blog", label: "Blog" },
      { href: "/admin/resources", label: "Resources" },
      { href: "/admin/morning-boost", label: "Morning Boost" },
      { href: "/admin/positivity-boosts", label: "Positivity Boost" },
      { href: "/admin/release-notes", label: "Release notes" },
    ],
  },
  {
    label: "Growth Studio",
    items: [
      { href: "/admin/focus-areas", label: "Focus areas" },
      { href: "/admin/issue-topics", label: "Issue topics" },
      { href: "/admin/pathways", label: "Pathways" },
      { href: "/admin/challenges", label: "Challenges" },
      { href: "/admin/tune-your-brain/content", label: "Brain Builder" },
      { href: "/admin/tune-your-brain/badges", label: "Brain Builder badges" },
      { href: "/admin/tune-your-brain/users", label: "Brain Builder users" },
    ],
  },
  {
    label: "Marketing Studio",
    items: [
      { href: "/admin/campaigns", label: "Campaigns" },
      { href: "/admin/email-templates", label: "Email templates" },
      { href: "/admin/automations", label: "Journeys" },
      { href: "/admin/suppression", label: "Suppression" },
    ],
  },
  {
    label: "Community & events",
    items: [
      { href: "/admin/groups", label: "Groups" },
      { href: "/admin/events", label: "Events" },
      { href: "/admin/loyalty", label: "Loyalty" },
      { href: "/admin/contact", label: "Contact" },
    ],
  },
  {
    label: "Ask The Fixer inbox",
    items: [
      { href: "/admin/questions", label: "Ask The Fixer" },
    ],
  },
  {
    label: "Partner management",
    items: [
      { href: "/admin/territories", label: "Territories" },
      { href: "/admin/territory-requests", label: "Territory requests" },
      { href: "/admin/affiliates", label: "Affiliates" },
      { href: "/admin/commissions", label: "Commissions" },
    ],
  },
  {
    label: "Commerce & memberships",
    items: [
      { href: "/admin/products", label: "Products" },
      { href: "/admin/gift-codes", label: "Gift codes" },
      { href: "/admin/memberships", label: "Memberships" },
      { href: "/admin/book-orders", label: "Book orders" },
    ],
  },
  {
    label: "Media library",
    items: [
      { href: "/admin/media", label: "Media library" },
    ],
  },
  {
    label: "System administration",
    items: [
      { href: "/admin/team", label: "Invite admin" },
      { href: "/admin/settings", label: "Settings" },
      { href: "/admin/blocked-emails", label: "Blocked emails" },
    ],
  },
  {
    label: "Audit & accountability",
    items: [
      { href: "/admin/audit", label: "Audit log" },
    ],
  },
];

// Every page the sidebar links to, as the command palette sees it.
const PALETTE_PAGES: PagePick[] = [
  { href: STANDALONE.href, label: STANDALONE.label, group: "Overview" },
  ...NAV_GROUPS.flatMap((g) => g.items.map((i) => ({ href: i.href, label: i.label, group: g.label }))),
];

interface AdminLayoutProps {
  children: React.ReactNode;
  // Every admin page has dark styles now. A page that turns out to need work
  // can pass darkReady={false} to stay light until it is fixed.
  darkReady?: boolean;
}

export function AdminLayout({ children, darkReady = true }: AdminLayoutProps) {
  const { data: session } = useSession();
  const router = useRouter();

  const isActive = (href: string, exact = false) =>
    exact
      ? router.pathname === href
      : router.pathname === href || router.pathname.startsWith(href + "/");

  const [dark, setDark] = useState(false);
  useEffect(() => {
    setDark(window.localStorage.getItem("fn_admin_theme") === "dark");
  }, []);
  const toggleTheme = () => {
    const next = !dark;
    setDark(next);
    window.localStorage.setItem("fn_admin_theme", next ? "dark" : "light");
  };
  const themed = darkReady && dark;

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [isMac, setIsMac] = useState(false);
  useEffect(() => {
    setIsMac(/Mac|iPhone|iPad/.test(navigator.platform));
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const logoUrl = useSiteLogoUrl();
  const [sidebarOpen, setSidebarOpen] = useState(false);

  // How many things are waiting on an admin, shown as small badges beside the
  // sidebar links. Loaded once per page change; a failure just shows no badges.
  const [navCounts, setNavCounts] = useState<Record<string, number>>({});
  useEffect(() => {
    let cancelled = false;
    fetch("/api/admin/nav-counts")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled && d?.counts) setNavCounts(d.counts);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [router.pathname]);

  useEffect(() => {
    setSidebarOpen(false);
  }, [router.pathname]);

  const [openGroups, setOpenGroups] = useState<Set<string>>(() => {
    const open = new Set<string>();
    for (const group of NAV_GROUPS) {
      if (group.items.some((item) => isActive(item.href))) {
        open.add(group.label);
      }
    }
    return open;
  });

  // Next Pages Router may retain this layout during client navigation.
  // Open the destination's group without collapsing manually opened groups.
  useEffect(() => {
    setOpenGroups((prev) => {
      const next = new Set(prev);
      for (const group of NAV_GROUPS) {
        if (group.items.some((item) => isActive(item.href))) next.add(group.label);
      }
      return next;
    });
  }, [router.pathname]);

  const toggleGroup = (label: string) => {
    setOpenGroups((prev) => {
      const next = new Set(prev);
      if (next.has(label)) next.delete(label);
      else next.add(label);
      return next;
    });
  };

  const sidebarContent = (
    <>
      <div className="flex min-h-20 shrink-0 items-center gap-2.5 border-b border-white/10 px-4 py-3">
        <Link href="/" className="flex min-w-0 flex-1 flex-col items-start gap-1.5 no-underline hover:no-underline">
          {logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={logoUrl} alt="Fixer Nation" className="h-auto w-full max-w-[176px] rounded-md bg-white object-contain p-1.5" />
          ) : (
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-navy-dark text-amber text-sm font-extrabold">
              ✓
            </span>
          )}
          <span className="text-xs font-bold tracking-wide text-white">Organization management</span>
        </Link>
        <button
          onClick={() => setSidebarOpen(false)}
          className="ml-auto flex h-7 w-7 items-center justify-center rounded-lg text-white/60 hover:bg-white/10 hover:text-white lg:hidden"
          aria-label="Close navigation"
        >
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
            <path d="M1 1l12 12M13 1L1 13" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round"/>
          </svg>
        </button>
      </div>

      <div className="shrink-0 px-2 pt-2">
        <button
          type="button"
          onClick={() => {
            setSidebarOpen(false);
            setPaletteOpen(true);
          }}
          aria-haspopup="dialog"
          className="flex w-full items-center gap-2 rounded-lg bg-white/10 px-3 py-2 text-left text-sm font-semibold text-white hover:bg-white/15 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber"
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <circle cx="7" cy="7" r="5" stroke="currentColor" strokeWidth="1.75" />
            <path d="M11 11l3.5 3.5" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
          </svg>
          Search
          <span className="ml-auto rounded bg-white/15 px-1.5 py-0.5 text-xs font-semibold text-white" aria-hidden="true">
            {isMac ? "⌘K" : "Ctrl K"}
          </span>
        </button>
      </div>

      <nav aria-label="Admin workspaces" className="flex-1 overflow-y-auto p-2">
        <Link
          href={STANDALONE.href}
          aria-current={isActive(STANDALONE.href, true) ? "page" : undefined}
          className={[
            "flex items-center rounded-lg px-3 py-2 text-sm font-bold no-underline transition-colors",
            isActive(STANDALONE.href, true)
              ? "border-l-4 border-amber bg-white/15 text-white font-extrabold"
              : "text-white/70 hover:bg-white/10 hover:text-white",
          ].join(" ")}
        >
          {STANDALONE.label}
        </Link>

        <div className="my-2 border-t border-white/10" />

        {NAV_GROUPS.map((group) => {
          const isOpen = openGroups.has(group.label);
          const hasActive = group.items.some((item) => isActive(item.href));
          return (
            <div key={group.label} className="mb-0.5">
              <button
                onClick={() => toggleGroup(group.label)}
                aria-expanded={isOpen}
                className={[
                  "flex w-full items-center gap-1.5 rounded-lg px-3 py-1.5 text-left text-xs font-semibold uppercase tracking-wide transition-colors",
                  hasActive && !isOpen
                    ? "text-white/80"
                    : "text-white/70 hover:text-white",
                ].join(" ")}
              >
                <svg
                  width="10"
                  height="10"
                  viewBox="0 0 10 10"
                  className="shrink-0 transition-transform duration-150"
                  style={{ transform: isOpen ? "rotate(90deg)" : "rotate(0deg)" }}
                  aria-hidden="true"
                >
                  <path d="M3 2l4 3-4 3" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                {group.label}
              </button>

              {isOpen && (
                <div className="ml-3 mt-0.5 border-l border-white/10 pl-2">
                  {group.items.map((item) => (
                    <Link
                      key={item.href}
                      href={item.href}
                      aria-current={isActive(item.href) ? "page" : undefined}
                      className={[
                        "flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-sm no-underline transition-colors",
                        isActive(item.href)
                          ? "bg-white/10 font-extrabold text-white"
                          : "font-medium text-white/75 hover:bg-white/10 hover:text-white",
                      ].join(" ")}
                    >
                      <span>{item.label}</span>
                      {navCounts[item.href] > 0 && (
                        <span className="rounded-full bg-amber px-2 py-0.5 text-xs font-bold text-navy-dark">
                          <span className="sr-only">{navCounts[item.href]} waiting</span>
                          <span aria-hidden="true">{navCounts[item.href] > 99 ? "99+" : navCounts[item.href]}</span>
                        </span>
                      )}
                    </Link>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </nav>

      <div className="shrink-0 border-t border-white/10 p-3">
        <div className="mb-2 rounded-lg px-3 py-2">
          <p className="text-xs font-semibold text-white">{session?.user?.name ?? session?.user?.email}</p>
          <p className="text-xs text-white/70">
            {session?.user?.adminRole === "SUPER_ADMIN" ? "Super Admin" : "Admin"}
          </p>
        </div>
        {darkReady && (
          <button
            type="button"
            onClick={toggleTheme}
            aria-pressed={dark}
            className="w-full text-left rounded-lg px-3 py-2 text-xs font-semibold text-white/60 hover:text-white transition-colors"
          >
            {dark ? "Switch to light mode" : "Switch to dark mode"}
          </button>
        )}
        <Link
          href="/"
          className="flex items-center rounded-lg px-3 py-2 text-xs font-semibold text-white/60 no-underline hover:text-white transition-colors"
        >
          ← Back to site
        </Link>
        <button
          onClick={() => signOut({ callbackUrl: "/" })}
          className="w-full text-left rounded-lg px-3 py-2 text-xs font-semibold text-white/60 hover:text-white transition-colors"
        >
          Sign Out
        </button>
      </div>
    </>
  );

  return (
    <div className={themed ? "dark" : ""}>
    <div className="flex h-screen overflow-hidden bg-cream dark:bg-slate-900">
      {/* Desktop sidebar — in-flow, always visible at lg+ */}
      <aside className="hidden w-64 shrink-0 flex-col border-r border-navy/10 bg-navy-dark lg:flex">
        {sidebarContent}
      </aside>

      {/* Mobile sidebar — fixed overlay, only rendered when open */}
      {sidebarOpen && (
        <>
          <div
            className="fixed inset-0 z-20 bg-black/50"
            onClick={() => setSidebarOpen(false)}
            aria-hidden="true"
          />
          <aside className="fixed inset-y-0 left-0 z-30 flex w-64 max-w-[90vw] flex-col border-r border-navy/10 bg-navy-dark">
            {sidebarContent}
          </aside>
        </>
      )}

      {/* Content */}
      <div className="flex min-w-0 flex-1 flex-col overflow-y-auto">
        {/* Mobile top bar */}
        <header className="sticky top-0 z-10 flex h-12 shrink-0 items-center gap-3 border-b border-navy/10 bg-white px-4 dark:border-white/10 dark:bg-slate-800 lg:hidden">
          <button
            onClick={() => setSidebarOpen(true)}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-navy hover:bg-navy/8 dark:text-slate-100"
            aria-label="Open navigation"
          >
            <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
              <path d="M2 4.5h14M2 9h14M2 13.5h14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
            </svg>
          </button>
          <span className="text-sm font-extrabold text-navy dark:text-slate-100">Fixer Nation Admin</span>
        </header>
        <main data-v62-admin-workspace className="flex-1 p-4 lg:p-8">{children}</main>
      </div>
    </div>
    <CommandPalette pages={PALETTE_PAGES} open={paletteOpen} onClose={() => setPaletteOpen(false)} />
    </div>
  );
}
