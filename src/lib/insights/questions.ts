// Summary tiles and plain-language insights for /admin/questions (Ask the Fixer).
// Works from the question list the page already holds, so the numbers follow
// the page as questions are answered.

import type { InsightData, StatTileData } from "@/components/dashboard/parts";
import { plural } from "@/lib/admin-stats";
import { agoLabel, durationLabel, oldestDays, withinDays } from "./queue-common";

export interface QuestionInput {
  status: string;
  createdAt: string;
  respondedAt: string | null;
}

export interface QuestionSummary {
  unanswered: number;
  oldestUnansweredDays: number | null;
  answeredThisWeek: number;
  /** Average milliseconds from asked to answered, over questions that have an answer date. */
  avgResponseMs: number | null;
}

export function summarizeQuestions(questions: QuestionInput[], now: number): QuestionSummary {
  const open = questions.filter((q) => q.status === "NEW" || q.status === "IN_REVIEW");
  const gaps = questions
    .filter((q) => q.respondedAt)
    .map((q) => new Date(q.respondedAt as string).getTime() - new Date(q.createdAt).getTime())
    .filter((ms) => Number.isFinite(ms) && ms >= 0);
  return {
    unanswered: open.length,
    oldestUnansweredDays: oldestDays(
      open.map((q) => q.createdAt),
      now
    ),
    answeredThisWeek: questions.filter((q) => withinDays(q.respondedAt, 7, now)).length,
    avgResponseMs: gaps.length > 0 ? gaps.reduce((a, b) => a + b, 0) / gaps.length : null,
  };
}

export function questionTiles(s: QuestionSummary): StatTileData[] {
  return [
    {
      label: "Unanswered",
      value: s.unanswered,
      hint: s.unanswered > 0 ? "New or in review" : "Nothing waiting",
      tone: s.unanswered > 0 ? "action" : undefined,
    },
    {
      label: "Oldest unanswered",
      value: s.oldestUnansweredDays === null ? "—" : s.oldestUnansweredDays === 0 ? "Today" : `${s.oldestUnansweredDays}d`,
      hint: s.oldestUnansweredDays === null ? "No open questions" : "Since it was asked",
    },
    { label: "Answered this week", value: s.answeredThisWeek, hint: "Last 7 days" },
    {
      label: "Average time to answer",
      value: s.avgResponseMs === null ? "—" : durationLabel(s.avgResponseMs),
      hint: s.avgResponseMs === null ? "No answers yet" : "Asked to answered",
    },
  ];
}

export function questionInsights(s: QuestionSummary): InsightData[] {
  if (s.unanswered <= 0) return [];
  const oldest = s.oldestUnansweredDays !== null ? ` The oldest was asked ${agoLabel(s.oldestUnansweredDays)}.` : "";
  return [
    {
      id: "unanswered-questions",
      tone: "action",
      text: `${plural(s.unanswered, "question is", "questions are")} waiting for an answer.${oldest}`,
      href: "#question-list",
      linkLabel: "Go to the list",
    },
  ];
}
