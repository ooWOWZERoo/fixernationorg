// Summary tiles and plain-language insights for /admin/contact.
// Works from the message list the page already holds, so the numbers follow
// the page as messages are opened or archived.

import type { InsightData, StatTileData } from "@/components/dashboard/parts";
import { plural } from "@/lib/admin-stats";
import { agoLabel, oldestDays, withinDays } from "./queue-common";

export interface ContactMessageInput {
  status: string;
  createdAt: string;
}

export interface ContactSummary {
  newCount: number;
  oldestNewDays: number | null;
  receivedThisWeek: number;
  archived: number;
}

export function summarizeContact(messages: ContactMessageInput[], now: number): ContactSummary {
  const fresh = messages.filter((m) => m.status === "NEW");
  return {
    newCount: fresh.length,
    oldestNewDays: oldestDays(
      fresh.map((m) => m.createdAt),
      now
    ),
    receivedThisWeek: messages.filter((m) => withinDays(m.createdAt, 7, now)).length,
    archived: messages.filter((m) => m.status === "ARCHIVED").length,
  };
}

export function contactTiles(s: ContactSummary): StatTileData[] {
  return [
    {
      label: "New messages",
      value: s.newCount,
      hint: s.newCount > 0 ? "Not opened yet" : "Everything has been opened",
      tone: s.newCount > 0 ? "action" : undefined,
    },
    {
      label: "Oldest new",
      value: s.oldestNewDays === null ? "—" : s.oldestNewDays === 0 ? "Today" : `${s.oldestNewDays}d`,
      hint: s.oldestNewDays === null ? "No new messages" : "Since it arrived",
    },
    { label: "Received this week", value: s.receivedThisWeek, hint: "Last 7 days" },
    { label: "Archived", value: s.archived },
  ];
}

export function contactInsights(s: ContactSummary): InsightData[] {
  if (s.newCount <= 0) return [];
  const oldest = s.oldestNewDays !== null ? ` The oldest arrived ${agoLabel(s.oldestNewDays)}.` : "";
  return [
    {
      id: "new-contact-messages",
      tone: "action",
      text: `${plural(s.newCount, "message has", "messages have")} not been opened yet.${oldest}`,
      href: "/admin/contact?filter=NEW",
      linkLabel: "Show new messages",
    },
  ];
}
