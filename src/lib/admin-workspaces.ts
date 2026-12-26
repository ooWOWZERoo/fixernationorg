export type AdminWorkspaceDefinition = { key: string; label: string; description: string; items: {href:string;label:string}[] };
export const ADMIN_WORKSPACES: AdminWorkspaceDefinition[] = [
  {
    key: "members",
    label: "Member management",
    description: "A consistent view of member roles, membership status and account tools.",
    items: [
      { href: "/admin/users", label: "Users" },
    ],
  },
  {
    key: "applications",
    label: "Applications & onboarding",
    description: "Manage provider, ambassador and affiliate application stages.",
    items: [
      { href: "/admin/applications", label: "Applications" },
      { href: "/admin/message-templates", label: "Message templates" },
    ],
  },
  {
    key: "crm",
    label: "CRM & contacts",
    description: "Manage contacts, segmentation, consent and relationship history.",
    items: [
      { href: "/admin/contacts", label: "Contacts" },
      { href: "/admin/custom-fields", label: "Custom fields" },
      { href: "/admin/lists", label: "Lists" },
    ],
  },
  {
    key: "content",
    label: "Content Studio",
    description: "One creative workspace for Morning Boost, Insights posts, resources, books and media.",
    items: [
      { href: "/admin/blog", label: "Insights" },
      { href: "/admin/resources", label: "Resources" },
      { href: "/admin/morning-boost", label: "Morning Boost" },
      { href: "/admin/positivity-boosts", label: "Positivity Boost" },
      { href: "/admin/release-notes", label: "Release notes" },
    ],
  },
  {
    key: "growth",
    label: "Growth Studio",
    description: "Bring Issues & Answers, focus areas, challenges and pathways together.",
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
    key: "marketing",
    label: "Marketing Studio",
    description: "Campaigns, audiences, templates and automation journeys in a consistent workspace.",
    items: [
      { href: "/admin/campaigns", label: "Campaigns" },
      { href: "/admin/email-templates", label: "Email templates" },
      { href: "/admin/automations", label: "Journeys" },
      { href: "/admin/suppression", label: "Suppression" },
    ],
  },
  {
    key: "community",
    label: "Community & events",
    description: "Manage groups, events and positive participation.",
    items: [
      { href: "/admin/groups", label: "Groups" },
      { href: "/admin/events", label: "Events" },
      { href: "/admin/loyalty", label: "Loyalty" },
      { href: "/admin/contact", label: "Contact" },
    ],
  },
  {
    key: "questions",
    label: "Ask The Fixer inbox",
    description: "Review questions and prepare personal responses.",
    items: [
      { href: "/admin/questions", label: "Ask The Fixer" },
    ],
  },
  {
    key: "partners",
    label: "Partner management",
    description: "Oversee provider presence, territories, referrals and commissions.",
    items: [
      { href: "/admin/territories", label: "Territories" },
      { href: "/admin/territory-requests", label: "Territory requests" },
      { href: "/admin/affiliates", label: "Affiliates" },
      { href: "/admin/commissions", label: "Commissions" },
    ],
  },
  {
    key: "commerce",
    label: "Commerce & memberships",
    description: "Review products, memberships, gift codes and book orders.",
    items: [
      { href: "/admin/products", label: "Products" },
      { href: "/admin/gift-codes", label: "Gift codes" },
      { href: "/admin/memberships", label: "Memberships" },
      { href: "/admin/book-orders", label: "Book orders" },
    ],
  },
  {
    key: "media",
    label: "Media library",
    description: "Manage and reuse media assets.",
    items: [
      { href: "/admin/media", label: "Media library" },
    ],
  },
  {
    key: "settings",
    label: "System administration",
    description: "Configuration, permissions, security and operational visibility.",
    items: [
      { href: "/admin/team", label: "Invite admin" },
      { href: "/admin/settings", label: "Settings" },
      { href: "/admin/blocked-emails", label: "Blocked emails" },
    ],
  },
  {
    key: "audit",
    label: "Audit & accountability",
    description: "Review the existing organization audit trail.",
    items: [
      { href: "/admin/audit", label: "Audit log" },
    ],
  },
  {
    key: "market",
    label: "Marketplace",
    description: "Switches, orders, buyer cases, bank disputes, payouts, seller scorecards, overdue orders, sellers, listing review, categories, agreements, commercial terms, trust policy, the ledger, launch drills and the launch gate for Fixer Market, the multi-seller marketplace.",
    items: [
      { href: "/admin/market", label: "Overview" },
      { href: "/admin/market/orders", label: "Orders" },
      { href: "/admin/market/cases", label: "Cases" },
      { href: "/admin/market/chargebacks", label: "Bank disputes" },
      { href: "/admin/market/payouts", label: "Payouts" },
      { href: "/admin/market/scorecards", label: "Seller scorecards" },
      { href: "/admin/market/overdue", label: "Overdue orders" },
      { href: "/admin/market/sellers", label: "Sellers" },
      { href: "/admin/market/moderation", label: "Listing review" },
      { href: "/admin/market/reports", label: "Reports" },
      { href: "/admin/market/reviews", label: "Reviews" },
      { href: "/admin/market/credentials", label: "Credentials" },
      { href: "/admin/market/categories", label: "Categories" },
      { href: "/admin/market/documents", label: "Agreements" },
      { href: "/admin/market/terms", label: "Commercial terms" },
      { href: "/admin/market/policy", label: "Policy" },
      { href: "/admin/market/ledger", label: "Ledger" },
      { href: "/admin/market/drills", label: "Launch drills" },
      { href: "/admin/market/launch-gate", label: "Launch gate" },
    ],
  },
  { key: "analytics", label: "Analytics & intelligence", description: "Review actual membership, activation and operational performance.", items: [{href:"/admin#operational-performance",label:"Operational performance"},{href:"/admin/insights",label:"Fixer Nation Insights"}] },
];

export function adminWorkspaceHref(key:string){ return "/admin?workspace="+encodeURIComponent(key); }
export function getAdminWorkspace(key: unknown){return typeof key==="string" ? ADMIN_WORKSPACES.find(w=>w.key===key) : undefined;}
