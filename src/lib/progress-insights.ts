// Plain-language nudges for My Progress, built only from numbers the page
// already loads. No milestone thresholds are assumed: every line states a fact
// the member's own data shows, or shows nothing.

export interface ProgressInsightInput {
  activePathways: number;
  activeChallenges: number;
  tybGamesPlayed: number;
  tybGamesTotal: number;
  tybGlobalStreak: number;
  tybLongestStreak: number;
}

export interface ProgressInsight {
  id: string;
  text: string;
  href: string;
  linkLabel: string;
}

export const MAX_PROGRESS_INSIGHTS = 3;

export function progressInsights(input: ProgressInsightInput): ProgressInsight[] {
  const out: ProgressInsight[] = [];

  const left = input.tybGamesTotal - input.tybGamesPlayed;
  if (input.tybGamesPlayed > 0 && left > 0) {
    out.push({
      id: "games-left",
      text: `You have tried ${input.tybGamesPlayed} of ${input.tybGamesTotal} Brain Builder games. ${left} ${left === 1 ? "is" : "are"} left to explore.`,
      href: "/tune-your-brain",
      linkLabel: "Pick a game",
    });
  }

  if (input.tybLongestStreak > 1 && input.tybGlobalStreak < input.tybLongestStreak) {
    out.push({
      id: "streak-record",
      text:
        input.tybGlobalStreak > 0
          ? `Your longest Brain Builder streak is ${input.tybLongestStreak} days. You are on ${input.tybGlobalStreak} now.`
          : `Your longest Brain Builder streak is ${input.tybLongestStreak} days. A new one starts with your next game.`,
      href: "/tune-your-brain",
      linkLabel: "Play today",
    });
  }

  if (input.activePathways === 0 && input.activeChallenges === 0) {
    out.push({
      id: "nothing-active",
      text: "You are not in a challenge or a pathway right now.",
      href: "/challenges",
      linkLabel: "Find a challenge",
    });
  }

  return out.slice(0, MAX_PROGRESS_INSIGHTS);
}
