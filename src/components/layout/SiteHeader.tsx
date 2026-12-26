import { CartLink } from "@/components/cart/CartLink";
import { useState, useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/router";
import { signOut, useSession } from "next-auth/react";
import { useSiteLogoUrl } from "@/hooks/useSiteLogoUrl";
import { useMarketLink } from "@/hooks/useSiteSettings";
import { NotificationBell } from "@/components/notifications/NotificationBell";

interface NavLink {
  href: string;
  label: string;
  dropdown?: { href: string; label: string }[];
}

const NAV_LINKS: NavLink[] = [
  { href: "/", label: "Home", dropdown: [
    { href: "/about", label: "Meet the Author" },
    { href: "/contact", label: "Contact" },
  ]},
  { href: "/issues", label: "Issues & Answers", dropdown: [
    { href: "/challenges", label: "Fixer Challenges" },
    { href: "/pathways", label: "Growth Pathways" },
    { href: "/resources", label: "Member Library" },
  ]},
  { href: "/blog", label: "Resources", dropdown: [
    { href: "/blog", label: "Insights" },
    { href: "/morning-boost", label: "Morning Boost" },
    { href: "/ask-the-fixer", label: "Ask The Fixer" },
    { href: "/books", label: "Fixer Reads" },
  ]},
  { href: "/network", label: "Community", dropdown: [
    { href: "/network", label: "FN Network" },
    { href: "/events", label: "Events" },
    { href: "/providers", label: "Find a Provider" },
    { href: "/ambassadors", label: "Find an Ambassador" },
  ]},
  { href: "/join", label: "Membership", dropdown: [
    { href: "/service-provider", label: "Service Provider Program" },
    { href: "/brand-ambassador", label: "Brand Ambassador Program" },
    { href: "/become-a-provider", label: "Become a Provider" },
    { href: "/become-an-ambassador", label: "Become an Ambassador" },
    { href: "/become-an-affiliate", label: "Become an Affiliate" },
  ]},
];

/** Only shown while a Super Admin has the header link on and the marketplace is open. */
const MARKET_LINK: NavLink = { href: "/market", label: "Fixer Market" };

// One-click path into each role's own profile page from the account menu --
// without this, reaching /account/business, /account/ambassador, or
// /account/affiliate requires already being on /account/profile first and
// noticing the role-specific section in AccountNav there.
const ROLE_PROFILE_LINK: Record<string, { href: string; label: string }> = {
  PROVIDER: { href: "/account/business", label: "Business Profile" },
  AMBASSADOR: { href: "/account/ambassador", label: "Ambassador Profile" },
  AFFILIATE: { href: "/account/affiliate", label: "Affiliate Profile" },
};

export function SiteHeader() {
  const { data: session } = useSession();
  const router = useRouter();
  const [menuOpen, setMenuOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const logoUrl = useSiteLogoUrl();
  const navLinks = useMarketLink() ? [...NAV_LINKS, MARKET_LINK] : NAV_LINKS;
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!session) return;
    // Seed from the JWT immediately, then refresh from the profile API so
    // avatar updates appear without requiring a re-login.
    if (session.user?.image) setAvatarUrl(session.user.image);
    fetch("/api/account/profile")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (d?.socialProfile?.avatarUrl) setAvatarUrl(d.socialProfile.avatarUrl); });
  }, [session?.user?.id]);

  useEffect(() => {
    if (!session) return;
    const fetchUnread = () =>
      fetch("/api/network/messages/unread")
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => d && setUnreadCount(d.count));
    fetchUnread();
    const interval = setInterval(fetchUnread, 30000);
    return () => clearInterval(interval);
  }, [session]);

  const isActive = (href: string) =>
    href === "/" ? router.pathname === "/" : router.pathname.startsWith(href);

  return (
    <header className="sticky top-0 z-50 border-b border-navy/8 bg-white">
      {/*
        Full-bleed, not centered in a max-w column: the logo pins to the
        true left edge of the browser (just inset by the padding below),
        and this row is a wrapping flex container rather than a fixed-height
        nowrap row -- on a wide viewport everything fits on one line, but
        once the logo + full nav + account widget genuinely don't fit
        side-by-side, the nav wraps down to its own full-width second line
        instead of squeezing (which is what caused labels to wrap
        word-by-word before). The exact wrap point is driven by real
        content width, not a fixed pixel breakpoint, so it stays correct
        regardless of logo size or how many nav items there are.
      */}
      <div className="flex w-full flex-wrap items-center justify-between gap-y-1 px-4 py-1 sm:px-6 lg:px-8 xl:px-10">

        {/* Brand */}
        <Link
          href="/"
          className="flex shrink-0 items-center no-underline hover:no-underline"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={logoUrl}
            alt="Fixer Nation"
            className="h-12 w-auto max-w-[calc(100vw-13rem)] object-contain sm:h-16 lg:h-20 xl:max-w-[440px]"
          />
        </Link>

        {/* Desktop nav -- one atomic flex item in the wrapping row above, so
            if it doesn't fit alongside the logo and account widget, the
            whole nav drops to its own line rather than any single label
            wrapping mid-word. */}
        <nav aria-label="Main navigation" className="hidden max-w-full flex-wrap items-center gap-1 lg:flex">
          {navLinks.map((link) => {
            if (link.dropdown) {
              return (
                <div key={link.href} className="group relative shrink-0">
                  <Link
                    href={link.href}
                    className={[
                      "relative flex items-center gap-1 whitespace-nowrap rounded-lg px-2.5 py-2 text-sm font-bold transition-colors no-underline",
                      (isActive(link.href) || link.dropdown.some((sub) => isActive(sub.href))) ? "text-amber-dark" : "text-navy hover:text-navy/70",
                    ].join(" ")}
                  >
                    {link.label}
                    <span aria-hidden="true" className="text-[10px] text-ink-soft">▾</span>
                    {link.href === "/network" && session && unreadCount > 0 && (
                      <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-amber px-1 text-[10px] font-bold text-navy-dark">
                        {unreadCount > 9 ? "9+" : unreadCount}
                      </span>
                    )}
                  </Link>
                  <div className={["absolute top-full z-20 hidden pt-1 group-hover:block group-focus-within:block", ["/join", "/network"].includes(link.href) ? "right-0" : "left-0"].join(" ")}>
                    <div className="w-52 overflow-hidden rounded-2xl border border-navy/6 bg-white shadow-[0_24px_50px_-20px_rgba(20,40,56,0.35)]">
                      {link.dropdown.map((sub) => (
                        <Link
                          key={sub.href}
                          href={sub.href}
                          className={["block px-4 py-3 text-sm font-semibold no-underline hover:bg-cream-panel", isActive(sub.href) ? "text-amber-dark" : "text-ink"].join(" ")}
                        >
                          {sub.label}
                        </Link>
                      ))}
                    </div>
                  </div>
                </div>
              );
            }
            return (
              <Link
                key={link.href}
                href={link.href}
                className={[
                  "relative shrink-0 whitespace-nowrap rounded-lg px-2.5 py-2 text-sm font-bold transition-colors no-underline",
                  isActive(link.href) ? "text-amber-dark" : "text-navy hover:text-navy/70",
                ].join(" ")}
              >
                {link.label}
                {link.href === "/network" && session && unreadCount > 0 && (
                  <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-amber px-1 text-[10px] font-bold text-navy-dark">
                    {unreadCount > 9 ? "9+" : unreadCount}
                  </span>
                )}
              </Link>
            );
          })}
        </nav>

        {/* Auth CTAs + hamburger */}
        <div className="flex items-center gap-2 sm:gap-3">
          <CartLink />
          {session ? (
            <div className="relative hidden shrink-0 lg:block">
              <button
                onClick={() => setUserMenuOpen((o) => !o)}
                className="flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg px-2.5 py-2 text-sm font-bold text-navy hover:text-navy/70 transition-colors"
              >
                {avatarUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={avatarUrl} alt="" className="h-7 w-7 shrink-0 rounded-full object-cover" />
                ) : (
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-navy text-xs font-bold text-amber">
                    {session.user?.name?.[0]?.toUpperCase() ?? "U"}
                  </span>
                )}
                <span className="whitespace-nowrap">{session.user?.name ?? session.user?.email}</span>
              </button>
              {userMenuOpen && (
                <>
                  <div className="fixed inset-0 z-10" onClick={() => setUserMenuOpen(false)} />
                  <div className="absolute right-0 z-20 mt-1 w-52 overflow-hidden rounded-2xl border border-navy/6 bg-white shadow-[0_24px_50px_-20px_rgba(20,40,56,0.35)]">
                    <Link href="/dashboard" className="block px-4 py-3 text-sm font-semibold text-ink no-underline hover:bg-cream-panel" onClick={() => setUserMenuOpen(false)}>
                      Dashboard
                    </Link>
                    <Link href="/account/profile" className="block px-4 py-3 text-sm font-semibold text-ink no-underline hover:bg-cream-panel" onClick={() => setUserMenuOpen(false)}>
                      My Profile
                    </Link>
                    <Link href="/account/home" className="block px-4 py-3 text-sm font-semibold text-ink no-underline hover:bg-cream-panel" onClick={() => setUserMenuOpen(false)}>
                      My Journey
                    </Link>
                    <Link href="/account" className="block px-4 py-3 text-sm font-semibold text-ink no-underline hover:bg-cream-panel" onClick={() => setUserMenuOpen(false)}>
                      Account Settings
                    </Link>
                    {ROLE_PROFILE_LINK[session.user?.role ?? ""] && (
                      <Link
                        href={ROLE_PROFILE_LINK[session.user?.role ?? ""].href}
                        className="block px-4 py-3 text-sm font-semibold text-ink no-underline hover:bg-cream-panel"
                        onClick={() => setUserMenuOpen(false)}
                      >
                        {ROLE_PROFILE_LINK[session.user?.role ?? ""].label}
                      </Link>
                    )}
                    {["ADMIN", "SUPER_ADMIN"].includes(session.user?.adminRole ?? "") && (
                      <Link href="/admin" className="block border-t border-navy/8 px-4 py-3 text-sm font-semibold text-navy no-underline hover:bg-cream-panel" onClick={() => setUserMenuOpen(false)}>
                        Admin Dashboard
                      </Link>
                    )}
                    <button
                      onClick={() => signOut({ callbackUrl: "/" })}
                      className="w-full text-left border-t border-navy/8 px-4 py-3 text-sm font-semibold text-ink hover:bg-cream-panel"
                    >
                      Sign Out
                    </button>
                  </div>
                </>
              )}
            </div>
          ) : (
            <div className="hidden items-center gap-4 lg:flex">
              <Link
                href="/signin"
                className="text-sm font-bold text-navy no-underline hover:text-navy/70 transition-colors"
              >
                Log In
              </Link>
            </div>
          )}
          {session && <NotificationBell />}

          {/* Hamburger */}
          <button
            className="flex h-9 w-9 items-center justify-center rounded-lg text-navy hover:bg-navy/6 lg:hidden"
            onClick={() => setMenuOpen((o) => !o)}
            aria-label={menuOpen ? "Close menu" : "Open menu"}
            aria-expanded={menuOpen}
          >
            {menuOpen ? (
              <svg className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                <path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" />
              </svg>
            ) : (
              <svg className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                <path fillRule="evenodd" d="M3 5a1 1 0 011-1h12a1 1 0 110 2H4a1 1 0 01-1-1zM3 10a1 1 0 011-1h12a1 1 0 110 2H4a1 1 0 01-1-1zM3 15a1 1 0 011-1h12a1 1 0 110 2H4a1 1 0 01-1-1z" clipRule="evenodd" />
              </svg>
            )}
          </button>
        </div>
      </div>

      {/* Mobile menu */}
      {menuOpen && (
        <div className="max-h-[calc(100dvh-5rem)] overflow-y-auto overscroll-contain border-t border-navy/8 bg-white px-4 pb-4 pt-2 lg:hidden">
          <nav aria-label="Mobile navigation" className="flex flex-col">
            {navLinks.map((link) => (
              <div key={link.href}>
                <Link
                  href={link.href}
                  className={[
                    "block rounded-lg px-3 py-2.5 text-sm font-bold no-underline transition-colors",
                    (isActive(link.href) || link.dropdown?.some((sub) => isActive(sub.href))) ? "text-amber-dark" : "text-navy hover:bg-cream-panel",
                  ].join(" ")}
                  onClick={() => setMenuOpen(false)}
                >
                  {link.label}
                  {link.href === "/network" && session && unreadCount > 0 && (
                    <span className="ml-2 inline-flex min-w-4 items-center justify-center rounded-full bg-amber px-1 text-[10px] font-bold text-navy-dark">
                      {unreadCount > 9 ? "9+" : unreadCount}
                    </span>
                  )}
                </Link>
                {link.dropdown?.map((sub) => (
                  <Link
                    key={sub.href}
                    href={sub.href}
                    className={[
                      "block rounded-lg py-2 pl-7 pr-3 text-sm font-semibold no-underline transition-colors",
                      isActive(sub.href) ? "text-amber-dark" : "text-ink-soft hover:bg-cream-panel hover:text-navy",
                    ].join(" ")}
                    onClick={() => setMenuOpen(false)}
                  >
                    {sub.label}
                  </Link>
                ))}
              </div>
            ))}
          </nav>
          <div className="mt-3 flex flex-col gap-2 border-t border-navy/8 pt-3">
            {session ? (
              <>
                <Link href="/dashboard" className="rounded-lg px-3 py-2.5 text-sm font-bold text-navy no-underline hover:bg-cream-panel" onClick={() => setMenuOpen(false)}>
                  Dashboard
                </Link>
                <Link href="/account/profile" className="rounded-lg px-3 py-2.5 text-sm font-bold text-navy no-underline hover:bg-cream-panel" onClick={() => setMenuOpen(false)}>
                  My Profile
                </Link>
                <Link href="/account/home" className="rounded-lg px-3 py-2.5 text-sm font-bold text-navy no-underline hover:bg-cream-panel" onClick={() => setMenuOpen(false)}>
                  My Journey
                </Link>
                <Link href="/account" className="rounded-lg px-3 py-2.5 text-sm font-bold text-navy no-underline hover:bg-cream-panel" onClick={() => setMenuOpen(false)}>
                  Account Settings
                </Link>
                {ROLE_PROFILE_LINK[session.user?.role ?? ""] && (
                  <Link
                    href={ROLE_PROFILE_LINK[session.user?.role ?? ""].href}
                    className="rounded-lg px-3 py-2.5 text-sm font-bold text-navy no-underline hover:bg-cream-panel"
                    onClick={() => setMenuOpen(false)}
                  >
                    {ROLE_PROFILE_LINK[session.user?.role ?? ""].label}
                  </Link>
                )}
                {["ADMIN", "SUPER_ADMIN"].includes(session.user?.adminRole ?? "") && (
                  <Link href="/admin" className="rounded-lg px-3 py-2.5 text-sm font-bold text-navy no-underline hover:bg-cream-panel" onClick={() => setMenuOpen(false)}>
                    Admin Dashboard
                  </Link>
                )}
                <button onClick={() => signOut({ callbackUrl: "/" })} className="text-left rounded-lg px-3 py-2.5 text-sm font-bold text-navy hover:bg-cream-panel">
                  Sign Out
                </button>
              </>
            ) : (
              <Link href="/signin" className="rounded-lg px-3 py-2.5 text-center text-sm font-bold text-navy no-underline hover:bg-cream-panel" onClick={() => setMenuOpen(false)}>
                Log In
              </Link>
            )}
          </div>
        </div>
      )}
    </header>
  );
}

