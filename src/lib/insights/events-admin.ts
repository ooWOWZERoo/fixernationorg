// Summary cards and insights for the admin events page. Pure: no database access.
import type { InsightData, StatTileData } from "@/components/dashboard/parts";
import { DAY_MS, plural } from "@/lib/admin-stats";

export interface EventInput {
  id: string;
  title: string;
  startsAt: Date | string;
  publishedAt: Date | string | null;
  capacity: number | null;
  rsvpCount: number;
}

export interface EventsSummary {
  hasEvents: boolean;
  upcoming: number;
  upcomingDrafts: number;
  firstUpcomingDraftId: string | null;
  upcomingRsvps: number;
  // Percent of seats taken across upcoming events that set a limit; null when none do.
  capacityPct: number | null;
  capacityEvents: number;
  next: { id: string; title: string; msAway: number; rsvps: number } | null;
}

export function summarizeEvents(events: EventInput[], now: number = Date.now()): EventsSummary {
  const future = events
    .map((e) => ({ e, t: new Date(e.startsAt).getTime() }))
    .filter((x) => !Number.isNaN(x.t) && x.t >= now)
    .sort((a, b) => a.t - b.t);
  const upcoming = future.filter((x) => x.e.publishedAt);
  const drafts = future.filter((x) => !x.e.publishedAt);

  const limited = upcoming.filter((x) => (x.e.capacity ?? 0) > 0);
  const seats = limited.reduce((n, x) => n + (x.e.capacity ?? 0), 0);
  const taken = limited.reduce((n, x) => n + Math.min(x.e.rsvpCount, x.e.capacity ?? 0), 0);

  const first = upcoming[0];
  return {
    hasEvents: events.length > 0,
    upcoming: upcoming.length,
    upcomingDrafts: drafts.length,
    firstUpcomingDraftId: drafts[0]?.e.id ?? null,
    upcomingRsvps: upcoming.reduce((n, x) => n + x.e.rsvpCount, 0),
    capacityPct: seats > 0 ? Math.round((taken / seats) * 100) : null,
    capacityEvents: limited.length,
    next: first ? { id: first.e.id, title: first.e.title, msAway: first.t - now, rsvps: first.e.rsvpCount } : null,
  };
}

function awayLabel(msAway: number): string {
  if (msAway < DAY_MS) return "Under a day";
  const d = Math.ceil(msAway / DAY_MS);
  return `In ${plural(d, "day")}`;
}

export function eventsTiles(s: EventsSummary): StatTileData[] {
  if (!s.hasEvents) return [];
  const tiles: StatTileData[] = [];
  if (s.next) {
    tiles.push({
      label: "Next event",
      value: awayLabel(s.next.msAway),
      hint: `${s.next.title} · ${plural(s.next.rsvps, "RSVP")}`,
      href: `/admin/events/${s.next.id}`,
    });
  }
  tiles.push({
    label: "Upcoming events",
    value: s.upcoming,
    hint: s.upcomingDrafts > 0 ? `${s.upcomingDrafts} more still in draft` : "published",
  });
  tiles.push({ label: "RSVPs for upcoming", value: s.upcomingRsvps, hint: "registered, not cancelled" });
  if (s.capacityPct !== null) {
    tiles.push({
      label: "Seats taken",
      value: `${s.capacityPct}%`,
      hint: `across ${plural(s.capacityEvents, "event")} with a limit`,
    });
  }
  return tiles;
}

export function eventsInsights(s: EventsSummary): InsightData[] {
  if (!s.hasEvents) return [];
  const out: InsightData[] = [];
  if (s.next && s.next.msAway <= 7 * DAY_MS) {
    const when = s.next.msAway < DAY_MS ? "in under a day" : `in ${plural(Math.ceil(s.next.msAway / DAY_MS), "day")}`;
    out.push({
      id: "next-event-soon",
      tone: s.next.rsvps === 0 ? "action" : "watch",
      text:
        s.next.rsvps === 0
          ? `"${s.next.title}" starts ${when} and nobody has RSVP'd yet.`
          : `"${s.next.title}" starts ${when} with ${plural(s.next.rsvps, "RSVP")}.`,
      href: `/admin/events/${s.next.id}`,
      linkLabel: "Open event",
    });
  }
  if (s.upcoming === 0) {
    if (s.upcomingDrafts > 0 && s.firstUpcomingDraftId) {
      out.push({
        id: "upcoming-all-drafts",
        tone: "action",
        text: `${plural(s.upcomingDrafts, "upcoming event")} ${s.upcomingDrafts === 1 ? "is" : "are"} still a draft, so members can't RSVP yet.`,
        href: `/admin/events/${s.firstUpcomingDraftId}`,
        linkLabel: "Open the draft",
      });
    } else {
      out.push({
        id: "no-upcoming-events",
        tone: "watch",
        text: "No upcoming event is published. Add one so members have something to sign up for.",
        href: "/admin/events/new",
        linkLabel: "New event",
      });
    }
  }
  return out;
}
