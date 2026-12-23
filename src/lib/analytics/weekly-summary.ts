// The weekly summary email (Phase 5).
//
// Off until a Super Admin adds at least one address in Analytics Settings, and
// only runs while collection is on. It covers the last seven full days in the
// reporting timezone, against the seven before them, and carries the same
// numbers and findings as the Growth Insights page. It is written once per
// week: the day it covered is remembered, so a retried cron run cannot send it
// twice. Sending is injected, so tests never touch a mail server.

import type { AnalyticsConfig } from "./config";
import { saveConfig, type RawDb } from "./store";
import { growthReport, type GrowthReport } from "./growth-report";
import { addDays, formatRange, localDate, type LocalRange } from "./ranges";
import type { Db } from "./reports";

export const LAST_SENT_KEY = "weeklySummaryLastSent";
const MAX_FINDINGS_IN_EMAIL = 5;

/** The seven full days ending yesterday, and the seven before them. Pure. */
export function summaryRanges(now: Date, tz: string): { range: LocalRange; compareRange: LocalRange } {
  const to = addDays(localDate(now, tz), -1);
  const from = addDays(to, -6);
  return { range: { from, to }, compareRange: { from: addDays(from, -7), to: addDays(from, -1) } };
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export interface SummaryEmail {
  subject: string;
  html: string;
  text: string;
}

export function buildSummaryEmail(report: GrowthReport, siteUrl: string): SummaryEmail {
  const period = formatRange(report.range);
  const link = `${siteUrl.replace(/\/$/, "")}/admin/insights/growth`;
  const findings = report.findings.slice(0, MAX_FINDINGS_IN_EMAIL);
  const subject = `Fixer Nation weekly summary: ${period}`;

  const nums = report.headline.map((h) => `<tr><td style="padding:4px 16px 4px 0;color:#555">${esc(h.label)}</td><td style="padding:4px 0"><strong>${esc(h.value)}</strong>${h.change ? ` <span style="color:#555;font-size:12px">${esc(h.change)}</span>` : ""}</td></tr>`).join("");
  const items = findings.map((f) => `<li style="margin-bottom:10px"><strong>${esc(f.title)}</strong><br>${esc(f.detail)}</li>`).join("");
  const html = [
    `<p>Here is how ${esc(period)} went on fixernation.org.</p>`,
    `<table role="presentation" style="border-collapse:collapse">${nums}</table>`,
    findings.length
      ? `<p><strong>What stood out</strong></p><ul style="padding-left:18px">${items}</ul>`
      : `<p>Nothing stood out this week. Either the numbers held steady or there were too few people behind them to say more.</p>`,
    `<p><a href="${esc(link)}">Open Growth Insights</a> for the evidence, the possible reasons to check and the limits on each finding.</p>`,
    `<p style="color:#666;font-size:12px">These findings come from fixed rules over the Insights numbers. No AI model is involved. You get this email because your address is on the weekly summary list in Analytics Settings.</p>`,
  ].join("\n");

  const text = [
    `Here is how ${period} went on fixernation.org.`,
    "",
    ...report.headline.map((h) => `${h.label}: ${h.value}${h.change ? ` (${h.change})` : ""}`),
    "",
    findings.length ? "What stood out" : "Nothing stood out this week. Either the numbers held steady or there were too few people behind them to say more.",
    ...findings.flatMap((f) => ["", `- ${f.title}`, `  ${f.detail}`]),
    "",
    `Open Growth Insights: ${link}`,
    "",
    "These findings come from fixed rules over the Insights numbers. No AI model is involved. You get this email because your address is on the weekly summary list in Analytics Settings.",
  ].join("\n");
  return { subject, html, text };
}

export type Sender = (to: string, mail: SummaryEmail) => Promise<void>;

export interface SummaryRun {
  sent: number;
  failed: number;
  skipped: "disabled" | "no_recipients" | "already_sent" | "no_data" | null;
  message: string;
}

export async function runWeeklySummary(db: Db & RawDb, config: AnalyticsConfig, now: Date, send: Sender, siteUrl: string): Promise<SummaryRun> {
  const none = (skipped: SummaryRun["skipped"], message: string): SummaryRun => ({ sent: 0, failed: 0, skipped, message });
  if (!config.enabled) return none("disabled", "Weekly summary skipped: collection is off.");
  const recipients = config.weeklySummaryRecipients.split(",").filter(Boolean);
  if (recipients.length === 0) return none("no_recipients", "Weekly summary is off: no recipients are set.");

  const { range, compareRange } = summaryRanges(now, config.reportingTimezone);
  const last = await db.$queryRaw<{ value: string }[]>`SELECT "value" FROM "Setting" WHERE "key" = ${"analytics." + LAST_SENT_KEY}`;
  if (last[0]?.value === range.to) return none("already_sent", `Weekly summary for ${range.to} was already sent.`);

  const report = await growthReport(db, config, range, compareRange, now);
  if (report.noData) return none("no_data", `Weekly summary not sent: no visits were collected for ${formatRange(range)}.`);

  const mail = buildSummaryEmail(report, siteUrl);
  let sent = 0;
  let failed = 0;
  for (const to of recipients) {
    try {
      await send(to, mail);
      sent += 1;
    } catch {
      failed += 1;
    }
  }
  // Remember the week once anyone has it, so a retry cannot send it twice to those who already did.
  if (sent > 0) await saveConfig(db, { [LAST_SENT_KEY]: range.to }, now);
  return { sent, failed, skipped: null, message: `Weekly summary for ${formatRange(range)}: sent to ${sent} recipient(s)${failed ? `, ${failed} failed` : ""}.` };
}
