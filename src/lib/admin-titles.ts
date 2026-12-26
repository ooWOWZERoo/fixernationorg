// Browser-tab titles for admin pages. Most admin pages never set their own, so
// _app.tsx uses this as the default; a page that sets its own <title> wins.
// Pure so the naming rules can be tested without a browser.

interface Section {
  label: string; // the list page
  one: string; // a single record, lower case
}

const SECTIONS: Record<string, Section> = {
  "/admin/users": { label: "Users", one: "user" },
  "/admin/applications": { label: "Applications", one: "application" },
  "/admin/message-templates": { label: "Message templates", one: "message template" },
  "/admin/territories": { label: "Territories", one: "territory" },
  "/admin/territory-requests": { label: "Territory requests", one: "territory request" },
  "/admin/affiliates": { label: "Affiliates", one: "affiliate" },
  "/admin/commissions": { label: "Commissions", one: "commission" },
  "/admin/automations": { label: "Journeys", one: "journey" },
  "/admin/blog": { label: "Insights", one: "Insights post" },
  "/admin/resources": { label: "Resources", one: "resource" },
  "/admin/morning-boost": { label: "Morning Boost", one: "Morning Boost" },
  "/admin/positivity-boosts": { label: "Positivity Boost", one: "positivity boost" },
  "/admin/tune-your-brain/content": { label: "Brain Builder content", one: "Brain Builder item" },
  "/admin/tune-your-brain/badges": { label: "Brain Builder badges", one: "badge" },
  "/admin/tune-your-brain/users": { label: "Brain Builder players", one: "player" },
  "/admin/questions": { label: "Ask The Fixer", one: "question" },
  "/admin/release-notes": { label: "Release notes", one: "release note" },
  "/admin/groups": { label: "Groups", one: "group" },
  "/admin/events": { label: "Events", one: "event" },
  "/admin/loyalty": { label: "Loyalty", one: "loyalty record" },
  "/admin/contact": { label: "Contact", one: "message" },
  "/admin/products": { label: "Products", one: "product" },
  "/admin/gift-codes": { label: "Gift codes", one: "gift code" },
  "/admin/memberships": { label: "Memberships", one: "membership" },
  "/admin/book-orders": { label: "Book orders", one: "book order" },
  "/admin/contacts": { label: "Contacts", one: "contact" },
  "/admin/custom-fields": { label: "Custom fields", one: "custom field" },
  "/admin/lists": { label: "Lists", one: "list" },
  "/admin/campaigns": { label: "Campaigns", one: "campaign" },
  "/admin/email-templates": { label: "Email templates", one: "email template" },
  "/admin/media": { label: "Media library", one: "media item" },
  "/admin/suppression": { label: "Suppression", one: "suppression record" },
  "/admin/focus-areas": { label: "Focus areas", one: "focus area" },
  "/admin/pathways": { label: "Pathways", one: "pathway" },
  "/admin/challenges": { label: "Challenges", one: "challenge" },
  "/admin/issue-topics": { label: "Issue topics", one: "issue topic" },
  "/admin/team": { label: "Invite admin", one: "admin" },
  "/admin/settings": { label: "Settings", one: "setting" },
  "/admin/audit": { label: "Audit log", one: "audit entry" },
  "/admin/blocked-emails": { label: "Blocked emails", one: "blocked email" },
  "/admin/insights": { label: "Fixer Nation Insights", one: "report" },
  "/admin/market": { label: "Marketplace", one: "marketplace record" },
  "/admin/market/orders": { label: "Marketplace orders", one: "marketplace order" },
  "/admin/market/cases": { label: "Buyer cases", one: "buyer case" },
  "/admin/market/chargebacks": { label: "Bank disputes", one: "bank dispute" },
  "/admin/market/payouts": { label: "Payouts", one: "payout" },
  "/admin/market/scorecards": { label: "Seller scorecards", one: "scorecard" },
  "/admin/market/overdue": { label: "Overdue orders", one: "overdue order" },
  "/admin/market/sellers": { label: "Sellers", one: "seller" },
  "/admin/market/moderation": { label: "Listing review", one: "listing" },
  "/admin/market/reports": { label: "Listing reports", one: "report" },
  "/admin/market/reviews": { label: "Reviews", one: "review" },
  "/admin/market/credentials": { label: "Seller credentials", one: "credential" },
  "/admin/market/categories": { label: "Categories", one: "category" },
  "/admin/market/documents": { label: "Agreements", one: "agreement" },
  "/admin/market/terms": { label: "Commercial terms", one: "terms version" },
  "/admin/market/policy": { label: "Marketplace policy", one: "policy value" },
  "/admin/market/ledger": { label: "Ledger", one: "ledger entry" },
  "/admin/market/drills": { label: "Launch drills", one: "launch drill" },
  "/admin/market/launch-gate": { label: "Launch gate", one: "launch gate item" },
};

// Pages whose name is not just "<section> list/new/details".
const EXACT: Record<string, string> = {
  "/admin": "Dashboard",
  "/admin/insights": "Fixer Nation Insights",
  "/admin/insights/realtime": "Real-Time Activity",
  "/admin/insights/audience": "Audience & Geography",
  "/admin/insights/acquisition": "Traffic Acquisition",
  "/admin/insights/pages": "Pages & Behavior",
  "/admin/insights/funnels": "Funnels",
  "/admin/insights/campaigns": "Campaigns & Affiliates",
  "/admin/insights/engagement": "Member Engagement",
  "/admin/insights/growth": "Growth Insights",
  "/admin/insights/settings": "Analytics Settings",
  "/admin/users/grant-membership": "Grant a membership",
  "/admin/book-orders/grant": "Grant a test order",
  "/admin/contacts/import": "Import contacts",
  "/admin/groups/[id]/requests": "Group join requests",
  "/admin/campaigns/[id]/edit": "Edit campaign",
  "/admin/message-templates/[key]": "Message template",
};

const upperFirst = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const isParam = (seg: string) => seg.startsWith("[") && seg.endsWith("]");

function humanize(seg: string): string {
  return upperFirst(seg.replace(/-/g, " "));
}

export function adminPageTitle(pathname: string): string | null {
  if (pathname !== "/admin" && !pathname.startsWith("/admin/")) return null;
  const path = pathname.replace(/\/$/, "") || "/";

  if (EXACT[path]) return `${EXACT[path]} — Admin`;

  // Longest section that is a whole-segment prefix of this path.
  const keys = Object.keys(SECTIONS)
    .filter((k) => path === k || path.startsWith(k + "/"))
    .sort((a, b) => b.length - a.length);
  const key = keys[0];

  if (key) {
    const sec = SECTIONS[key];
    const rest = path.slice(key.length).split("/").filter(Boolean);
    if (rest.length === 0) return `${sec.label} — Admin`;
    if (rest[0] === "new") return `New ${sec.one} — Admin`;
    const named = rest.filter((seg) => !isParam(seg));
    if (named.length === 0) return `${upperFirst(sec.one)} details — Admin`;
    return `${humanize(named[named.length - 1])} — ${sec.label} — Admin`;
  }

  // An admin page nobody has named yet: use its own last path piece.
  const last = path.split("/").filter((s) => s && !isParam(s)).pop() ?? "Admin";
  return `${humanize(last)} — Admin`;
}
