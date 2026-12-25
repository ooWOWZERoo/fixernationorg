// Turns a stored marketplace audit entry into a sentence for the seller timeline.
// Pure: no imports. Unknown actions fall back to the action name, and metadata
// is only ever read for the few keys listed here.

type Meta = Record<string, unknown> | null | undefined;

const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);
const lower = (v: unknown): string => (str(v) ?? "").toLowerCase().replace(/_/g, " ");

const FIELD_NAMES: Record<string, string> = {
  displayName: "name",
  slug: "web address",
  tier: "tier",
  bio: "bio",
  logoUrl: "logo",
  timezone: "time zone",
  status: "status",
  isTest: "test setting",
};

const CATEGORY_FIELDS: Record<string, string> = { name: "name", slug: "web address", parentId: "parent", taxCode: "tax code" };

export function describeAudit(action: string, metadata: Meta): { title: string; detail: string | null } {
  const m = (metadata ?? {}) as Record<string, unknown>;
  switch (action) {
    case "market.seller.created":
      return { title: m.via === "invite" ? "Seller created from an invitation" : "Seller created", detail: m.isTest === true ? "Test seller" : null };
    case "market.seller.updated": {
      const fields = Array.isArray(m.fields) ? m.fields.filter((f): f is string => typeof f === "string") : [];
      const names = fields.map((f) => FIELD_NAMES[f] ?? f);
      const status = fields.includes("status") && str(m.to) ? "Status is now " + lower(m.to) : null;
      const tier = str(m.tierFrom) && str(m.tierTo) ? "Tier went from " + lower(m.tierFrom) + " to " + lower(m.tierTo) : null;
      const test = fields.includes("isTest") ? (m.isTest === true ? "Marked as a test seller" : "No longer a test seller") : null;
      const detail = [status, tier, test, !status && !tier && !test && names.length > 0 ? "Changed: " + names.join(", ") : null].filter(Boolean).join(". ");
      return { title: "Seller updated", detail: detail || null };
    }
    case "market.seller.suspended":
      return { title: "Seller suspended", detail: str(m.reason) ? "Reason: " + m.reason : null };
    case "market.seller.reinstated":
      return { title: "Seller reinstated", detail: str(m.reason) ? "Had been suspended for: " + m.reason : null };
    case "market.seller.member_added":
      return { title: "Team member added", detail: str(m.role) ? "Role: " + lower(m.role) : null };
    case "market.seller.member_removed":
      return { title: "Team member removed", detail: str(m.role) ? "Role: " + lower(m.role) : null };
    case "market.terms.created": {
      const v = typeof m.version === "number" ? " version " + m.version : "";
      return { title: "Terms" + v + " added for this seller", detail: null };
    }
    case "market.terms.superseded": {
      const v = typeof m.version === "number" ? " version " + m.version : "";
      return { title: "Terms" + v + " replaced", detail: typeof m.supersededByVersion === "number" ? "Version " + m.supersededByVersion + " took over" : null };
    }
    case "market.agreement.accepted":
      return { title: "Seller agreement signed", detail: typeof m.version === "number" ? "Version " + m.version : null };
    case "market.connect.account_created":
      return { title: m.simulated === true ? "Simulated Stripe account created" : "Stripe account created", detail: null };
    case "market.connect.link_created":
      return { title: "Stripe setup opened", detail: null };
    case "market.connect.status_changed":
      return { title: "Stripe status changed", detail: m.transfersActive === true ? "Payouts are ready" : m.detailsSubmitted === true ? "Details submitted, payouts not ready" : "Details not submitted" };
    case "market.connect.refreshed":
      return { title: "Stripe status checked by an admin", detail: m.result === "ok" ? null : "The check didn't go through" };
    case "market.simulated.onboarding":
      return { title: "Simulated Stripe setup completed", detail: null };
    case "market.listing.approved":
      return { title: "Listing approved", detail: null };
    case "market.listing.rejected":
      return { title: "Listing sent back", detail: str(m.reason) ? "Reason: " + m.reason : null };
    case "market.listing.unpublished":
      return m.by === "ADMIN"
        ? { title: "Listing taken off the shop by an admin", detail: str(m.reason) ? "Reason: " + m.reason : null }
        : { title: "Listing unpublished by the seller", detail: null };
    case "market.listing.reinstated":
      return { title: "Listing put back on the shop", detail: m.takenDownBy === "ADMIN" ? "It had been taken down by an admin" : null };
    case "market.category.created":
      return { title: "Category added", detail: str(m.label) };
    case "market.category.updated": {
      const fields = Array.isArray(m.fields) ? m.fields.filter((f): f is string => typeof f === "string") : [];
      const active = fields.includes("active") ? (m.activeTo === true ? "Turned on" : "Turned off") : null;
      const rest = fields.filter((f) => f !== "active").map((f) => CATEGORY_FIELDS[f] ?? f);
      return { title: "Category updated", detail: [str(m.label), active, rest.length > 0 ? "Changed: " + rest.join(", ") : null].filter(Boolean).join(". ") || null };
    }
    case "market.category.deleted":
      return { title: "Category deleted", detail: str(m.label) };
    case "market.category.reordered":
      return { title: "Categories reordered", detail: null };
    default:
      return { title: action.replace(/^market\./, "").replace(/[._]/g, " "), detail: null };
  }
}
