// Open-rate trend and best/worst campaign for the admin Campaigns page. Pure.

export interface SentCampaignLike {
  id: string;
  name: string;
  status: string;
  sentAt: string | null;
  openRate: number | null;
  isRecurring: boolean;
  parentCampaignId: string | null;
}

export interface OpenRateSummary {
  // Open rates (0 to 1) for the last sent campaigns, oldest first.
  values: number[];
  latest: number;
  // Average of the others in the window.
  earlier: number;
  best: { id: string; name: string; rate: number };
  worst: { id: string; name: string; rate: number };
}

export const TREND_WINDOW = 10;

// Needs at least three sent campaigns with a recorded open rate; otherwise returns null.
export function summarizeOpenRates(campaigns: SentCampaignLike[]): OpenRateSummary | null {
  const sent = campaigns
    .filter((c) => c.status === "SENT" && c.sentAt && c.openRate != null && !(c.isRecurring && !c.parentCampaignId))
    .sort((a, b) => new Date(a.sentAt as string).getTime() - new Date(b.sentAt as string).getTime());
  if (sent.length < 3) return null;
  const window = sent.slice(-TREND_WINDOW);
  const values = window.map((c) => c.openRate as number);
  const latest = values[values.length - 1];
  const rest = values.slice(0, -1);
  const earlier = rest.reduce((a, b) => a + b, 0) / rest.length;
  let best = sent[0];
  let worst = sent[0];
  for (const c of sent) {
    if ((c.openRate as number) > (best.openRate as number)) best = c;
    if ((c.openRate as number) < (worst.openRate as number)) worst = c;
  }
  return {
    values,
    latest,
    earlier,
    best: { id: best.id, name: best.name, rate: best.openRate as number },
    worst: { id: worst.id, name: worst.name, rate: worst.openRate as number },
  };
}
