// Setup checklist and insight for the admin Settings page. Pure: booleans in, sentences out.
import type { InsightData } from "@/components/dashboard/parts";

export interface SetupItem {
  id: string;
  label: string;
  done: boolean;
  // Where to fix it. Items fixed outside the site (server settings) point at the checklist.
  href: string;
  // What to do when it is missing.
  fix: string;
}

export interface SetupInput {
  smtpConfigured: boolean;
  logoSet: boolean;
  accuracyTextSet: boolean;
  policyTextSet: boolean;
  contactTextSet: boolean;
}

export function setupItems(i: SetupInput): SetupItem[] {
  return [
    {
      id: "smtp",
      label: "Email sending is configured",
      done: i.smtpConfigured,
      href: "/admin/settings#setup-checklist",
      fix: "Add the SMTP settings to the hosting environment variables",
    },
    {
      id: "logo",
      label: "Site logo is uploaded",
      done: i.logoSet,
      href: "/admin/settings#branding",
      fix: "Upload a logo under Branding",
    },
    {
      id: "accuracy",
      label: "Accuracy agreement text is written",
      done: i.accuracyTextSet,
      href: "/admin/settings#agreement-content",
      fix: "Fill in the accuracy agreement text",
    },
    {
      id: "policy",
      label: "Conduct policy agreement text is written",
      done: i.policyTextSet,
      href: "/admin/settings#agreement-content",
      fix: "Fill in the conduct policy agreement text",
    },
    {
      id: "contact",
      label: "Contact consent agreement text is written",
      done: i.contactTextSet,
      href: "/admin/settings#agreement-content",
      fix: "Fill in the contact consent agreement text",
    },
  ];
}

export function setupInsights(items: SetupItem[]): InsightData[] {
  const missing = items.filter((i) => !i.done);
  if (missing.length === 0) return [];
  const names = missing.map((m) => m.label.replace(/ (is|are) .*$/, "").toLowerCase());
  return [
    {
      id: "settings-setup-incomplete",
      tone: missing.some((m) => m.id === "smtp") ? "action" : "watch",
      text: `${missing.length} of ${items.length} setup steps are still open: ${names.join(", ")}. Start with the first one.`,
      href: missing[0].href,
      linkLabel: "Go to the first one",
    },
  ];
}
