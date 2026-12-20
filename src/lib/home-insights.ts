// Short, plain-language nudges for My Journey Home. Pure functions over data
// the page already loads. Each rule needs a real fact (an unfinished goal on a
// live streak, a suggestion the member saved); otherwise nothing shows.

export interface HomeInsightInput {
  streak: number;
  hasIncompleteDailyGoal: boolean;
  tuneUpHref: string;
  savedTitle: string | null;
  savedHref: string;
}

export interface HomeInsight {
  id: string;
  text: string;
  href: string;
  linkLabel: string;
}

export const MAX_HOME_INSIGHTS = 2;

export function homeInsights(input: HomeInsightInput): HomeInsight[] {
  const out: HomeInsight[] = [];

  if (input.hasIncompleteDailyGoal && input.streak > 1) {
    out.push({
      id: "streak-at-risk",
      text: `Your ${input.streak}-day streak keeps going if you finish today's Brain Builder goal.`,
      href: input.tuneUpHref,
      linkLabel: "Play now",
    });
  }

  if (input.savedTitle) {
    out.push({
      id: "saved-suggestion",
      text: `You saved "${input.savedTitle}" for later.`,
      href: input.savedHref,
      linkLabel: "Open it",
    });
  }

  return out.slice(0, MAX_HOME_INSIGHTS);
}
