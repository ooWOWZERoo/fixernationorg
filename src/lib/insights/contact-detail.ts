// Summary strip rules for the admin contact detail page. Pure: values in, short labels out.
import type { StatTileData } from "@/components/dashboard/parts";

export interface ContactEngagementInput {
  lists: number;
  tags: number;
  lastActivityAt: string | null;
  received: number;
  opened: number;
  clicked: number;
  suppressionType: string | null;
  consentsOptedIn: number;
  consentsTotal: number;
}

function shortDate(iso: string | null): string {
  if (!iso) return "None yet";
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

export function contactEngagementTiles(i: ContactEngagementInput): StatTileData[] {
  const emailStatus: StatTileData = i.suppressionType
    ? {
        label: "Email status",
        value: "Suppressed",
        hint: `${i.suppressionType.toLowerCase()} suppression: campaigns skip this address`,
        tone: "action",
      }
    : i.consentsTotal === 0
      ? { label: "Email status", value: "No consent on file", hint: "No topic choices recorded" }
      : {
          label: "Email status",
          value: i.consentsOptedIn > 0 ? "Can email" : "Opted out",
          hint: `Opted in to ${i.consentsOptedIn} of ${i.consentsTotal} topics`,
          tone: i.consentsOptedIn === 0 ? "watch" : undefined,
        };
  return [
    { label: "Lists", value: i.lists },
    { label: "Tags", value: i.tags },
    { label: "Last activity", value: shortDate(i.lastActivityAt) },
    {
      label: "Emails received",
      value: i.received,
      hint: `${i.opened} opened, ${i.clicked} clicked`,
    },
    emailStatus,
  ];
}
