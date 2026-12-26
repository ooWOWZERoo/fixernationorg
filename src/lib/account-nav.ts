// What the account navigation shows, kept apart from how it looks so the
// grouping and "which page am I on" rules can be tested without a browser.

export type NavGroupId = "journey" | "account" | "business" | "ambassador" | "affiliate" | "seller";

export interface NavLinkDef {
  href: string;
  label: string;
  icon: string; // key into the icon set in AccountNav
}

export interface NavGroupDef {
  id: NavGroupId;
  label: string;
  links: NavLinkDef[];
}

const JOURNEY: NavGroupDef = {
  id: "journey",
  label: "My Journey",
  links: [
    { href: "/account/home", label: "Home", icon: "home" },
    { href: "/account/focus", label: "Focus & Goals", icon: "target" },
    { href: "/account/my-plan", label: "My Plan", icon: "list" },
    { href: "/account/actions", label: "My Actions", icon: "check" },
    { href: "/account/pathways", label: "My Pathways", icon: "route" },
    { href: "/account/challenges", label: "My Challenges", icon: "flag" },
    { href: "/account/checkin", label: "Daily Check-In", icon: "check" },
    { href: "/account/reflections", label: "Reflections", icon: "pencil" },
    { href: "/account/progress", label: "My Progress", icon: "chart" },
    { href: "/tune-your-brain", label: "Brain Builder", icon: "brain" },
  ],
};

const ACCOUNT: NavGroupDef = {
  id: "account",
  label: "Account",
  links: [
    { href: "/account/profile", label: "My Profile", icon: "user" },
    { href: "/account", label: "Settings", icon: "gear" },
    { href: "/account/security", label: "Security", icon: "lock" },
    { href: "/account/billing", label: "Billing", icon: "card" },
    { href: "/account/points", label: "Points", icon: "star" },
  ],
};

const MARKET_ORDERS: NavLinkDef = { href: "/account/market-orders", label: "Market orders", icon: "store" };
const BOOKINGS: NavLinkDef = { href: "/account/bookings", label: "Bookings", icon: "calendar" };

const MARKET_CASES: NavLinkDef = { href: "/account/market-cases", label: "Returns and problems", icon: "flag" };
const MARKET_REVIEWS: NavLinkDef = { href: "/account/market-reviews", label: "My reviews", icon: "star" };

const BUSINESS: NavGroupDef = {
  id: "business",
  label: "Business",
  links: [
    { href: "/account/business", label: "Business Profile", icon: "briefcase" },
    { href: "/account/provider/contacts", label: "My Contacts", icon: "people" },
    { href: "/account/provider/campaigns", label: "My Campaigns", icon: "megaphone" },
  ],
};

const AMBASSADOR: NavGroupDef = {
  id: "ambassador",
  label: "Ambassador",
  links: [
    { href: "/account/ambassador", label: "My Profile", icon: "badge" },
    { href: "/account/ambassador/materials", label: "Campaign Materials", icon: "folder" },
    { href: "/account/referrals", label: "Referrals", icon: "share" },
    { href: "/account/commissions", label: "Commissions", icon: "coin" },
  ],
};

const AFFILIATE: NavGroupDef = {
  id: "affiliate",
  label: "Affiliate",
  links: [
    { href: "/account/affiliate", label: "My Profile", icon: "badge" },
    { href: "/account/commissions", label: "Commissions", icon: "coin" },
  ],
};

const SELLER: NavGroupDef = {
  id: "seller",
  label: "Seller",
  links: [
    { href: "/account/seller", label: "Seller home", icon: "store" },
    { href: "/account/seller/orders", label: "Orders", icon: "box" },
    { href: "/account/seller/cases", label: "Cases", icon: "flag" },
    { href: "/account/seller/chargebacks", label: "Bank disputes", icon: "card" },
    { href: "/account/seller/reviews", label: "Reviews", icon: "star" },
    { href: "/account/seller/bookings", label: "Bookings", icon: "calendar" },
    { href: "/account/seller/performance", label: "Performance", icon: "chart" },
    { href: "/account/seller/fees", label: "Fees and payouts", icon: "coin" },
    { href: "/account/seller/listings", label: "My listings", icon: "list" },
    { href: "/account/seller/shipping", label: "Shipping", icon: "route" },
    { href: "/account/seller/availability", label: "Availability", icon: "calendar" },
    { href: "/account/seller/credentials", label: "Credentials", icon: "badge" },
  ],
};

// Journey and Account for everyone, plus one role group when the role has one.
// Selling is held through a seller team, never a role, so it is passed in.
// Market orders and Bookings each show once someone has one. Cases follow the marketplace switch too.
export function navGroups(role: string, opts: { seller?: boolean; marketOrders?: boolean; marketCases?: boolean; bookings?: boolean } = {}): NavGroupDef[] {
  const market = [...(opts.marketOrders ? [MARKET_ORDERS] : []), ...(opts.bookings ? [BOOKINGS] : []), ...(opts.marketCases ? [MARKET_CASES, MARKET_REVIEWS] : [])];
  const out = [JOURNEY, market.length > 0 ? { ...ACCOUNT, links: [...ACCOUNT.links, ...market] } : ACCOUNT];
  if (role === "PROVIDER") out.push(BUSINESS);
  else if (role === "AMBASSADOR") out.push(AMBASSADOR);
  else if (role === "AFFILIATE") out.push(AFFILIATE);
  if (opts.seller) out.push(SELLER);
  return out;
}

// Same rule the old nav used: /account matches itself only, every other link
// also matches the pages under it.
export function isLinkActive(href: string, pathname: string): boolean {
  if (href === "/account") return pathname === "/account";
  return pathname === href || pathname.startsWith(href + "/");
}

// The group that holds the page being viewed. A page in no group (an order
// detail, say) falls back to Account, where billing-type pages live.
export function activeGroupId(groups: NavGroupDef[], pathname: string): NavGroupId {
  for (const g of groups) {
    if (g.links.some((l) => isLinkActive(l.href, pathname))) return g.id;
  }
  return "account";
}
