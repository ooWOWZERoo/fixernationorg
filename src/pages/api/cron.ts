import type { NextApiRequest, NextApiResponse } from "next";
import { randomBytes, randomUUID } from "crypto";
import { db } from "@/lib/db";
import { sendEmail, sendTransactionalEmail } from "@/lib/email";
import { buildMorningBoostEmail } from "@/lib/emails/morning-boost";
import { buildApplicationExpiredEmail } from "@/lib/emails/expiration";
import { buildExpirationReminderEmail } from "@/lib/emails/expiration-reminder";
import { buildAccountInviteEmail } from "@/lib/emails/account-invite";
import { loadTemplate } from "@/lib/template-engine";
import { applyApplicationTags } from "@/lib/application-crm";
import { applicationRoleLabel, type ApplicationTypeKey } from "@/lib/application-labels";
import { ensureContactForUser, setConsent } from "@/lib/contacts";
import { clearConfigCache, loadConfig as loadAnalyticsConfig, purgeExpired } from "@/lib/analytics/store";
import { runWeeklySummary } from "@/lib/analytics/weekly-summary";
import { siteOrigin } from "@/lib/site-origin";
import { tryRemindAboutBookings, type ReminderReport } from "@/lib/market/booking-reminders";
import { tryRequestReviews, type RequestReport } from "@/lib/market/review-requests";
import { resumeDecisions } from "@/lib/market/case-decisions";
import { sweepCases } from "@/lib/market/cases";
import { alertChargebackDeadlines, syncAllChargebacks } from "@/lib/market/chargebacks";
import { runCredentialSweep } from "@/lib/market/credentials";
import { runScorecards } from "@/lib/market/scorecard";
import { runOverdueSweep } from "@/lib/market/scorecard-sweep";
import { getGateway } from "@/lib/market/gateway";
import { runMoneyJob } from "@/lib/market/money-job";
import { reconcileYesterday } from "@/lib/market/reconcile-daily";
import { runRollup } from "@/lib/analytics/rollup";
import { sendCampaignNow, continueCampaignSend, utcDayWindow } from "@/lib/send-campaign";
import { continueProviderCampaignSend, findPausedProviderCampaigns } from "@/lib/send-provider-campaign";
import {
  buildRenewalReminder30Email,
  buildRenewalReminder7Email,
  buildGiftExpiring30Email,
  buildGiftExpiring7Email,
  buildManualGrantExpiring30Email,
  buildManualGrantExpiring7Email,
} from "@/lib/emails/membership";

// Vercel's default execution limit (~10s) isn't enough to send a
// large-audience campaign in one invocation; this raises the ceiling so each
// hourly campaign-send-hourly-resume sweep (see send-campaign.ts) can get
// through more of the audience before its own time budget hands off to the
// next hourly tick.
export const config = { maxDuration: 60 };

const APP_URL = process.env.NEXT_PUBLIC_APP_URL ?? "https://fixernation.org";

// cPanel calls jobs not registered in vercel.json's cron list via HTTP, e.g.:
//   https://fixernation.org/api/cron?job=application-expiration-reminders&token=CRON_SECRET

const LOCK_TIMEOUT_MS = 5 * 60 * 1000;

type JobHandler = () => Promise<{ message: string }>;

async function runCampaignScheduler(): Promise<{ message: string }> {
  const now = new Date();

  const campaigns = await db.campaign.findMany({
    where: { status: "SCHEDULED", scheduledAt: { lte: now } },
    select: { id: true },
  });

  if (campaigns.length === 0) return { message: "No campaigns due to send" };

  // Delegates to the same full-featured send logic the manual "Send now"
  // button uses (audienceRules + listId, suppression, A/B, PUSH) — this
  // used to be a separate, listId-only reimplementation that silently
  // skipped any scheduled campaign using rule-based audienceRules.
  let processed = 0;
  let paused = 0;
  for (const campaign of campaigns) {
    const result = await sendCampaignNow(campaign.id).catch(() => null);
    if (!result) continue;
    if (result.status === "no_audience") {
      // Without this, a campaign with no listId/audienceRules stays
      // SCHEDULED forever and gets picked up by this same query every
      // hour, silently no-op'ing with no error or log. Pausing it removes
      // it from the `status: "SCHEDULED"` selection above.
      await db.campaign.update({ where: { id: campaign.id }, data: { status: "PAUSED" } }).catch(() => null);
      paused++;
      continue;
    }
    processed++;
  }

  const pausedNote = paused > 0 ? `; paused ${paused} with no audience configured` : "";
  return { message: `Processed ${processed} of ${campaigns.length} scheduled campaign${campaigns.length !== 1 ? "s" : ""}${pausedNote}` };
}

// Runs hourly (vercel.json: "0 * * * *"), gated below to only dispatch a
// given template during the UTC hour matching its own stored recurrenceTime
// ("HH:MM", UTC) — each template fires once, at its own admin-chosen time,
// instead of every template firing together at one fixed daily slot.
async function runCampaignRecurringDispatch(): Promise<{ message: string }> {
  const now = new Date();
  const scheduledDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const currentHourStr = String(now.getUTCHours()).padStart(2, "0");

  const templates = await db.campaign.findMany({
    where: {
      isRecurring: true,
      recurrenceActive: true,
      parentCampaignId: null,
      channelType: "EMAIL",
      isAbTest: false,
      recurrenceTime: { startsWith: `${currentHourStr}:` },
    },
  });

  let dispatched = 0;
  let skipped = 0;

  for (const template of templates) {
    try {
      // Atomically claim today's slot for this template — a unique
      // violation means another invocation already handled today, even
      // under overlapping cron ticks (on top of the CronJob per-job lock
      // below, which already prevents two concurrent runs of this job).
      let run;
      try {
        run = await db.recurrenceRun.create({
          data: { templateId: template.id, scheduledDate, outcome: "SENT" },
        });
      } catch {
        skipped++;
        continue;
      }

      if (template.recurrenceSource === "MORNING_BOOST") {
        const { startOfDay, endOfDay } = utcDayWindow(now);
        const entry = await db.morningBoost.findFirst({
          where: { publishedAt: { gte: startOfDay, lt: endOfDay } },
          select: { id: true, title: true, body: true, authorName: true, publishedAt: true, slug: true, excerpt: true, imageUrl: true, videoUrl: true },
        });

        if (!entry || !entry.publishedAt || entry.id === template.lastMorningBoostId) {
          await db.recurrenceRun.update({
            where: { id: run.id },
            data: { outcome: entry ? "SKIPPED_DUPLICATE_CONTENT" : "SKIPPED_NO_CONTENT" },
          });
          skipped++;
          continue;
        }

        const { subject, html, text } = buildMorningBoostEmail(
          { ...entry, publishedAt: new Date(entry.publishedAt) },
          null
        );

        const child = await db.campaign.create({
          data: {
            name: `${template.name} — ${scheduledDate.toISOString().slice(0, 10)}`,
            channelType: "EMAIL",
            subject,
            htmlBody: html,
            textBody: text,
            fromName: template.fromName,
            fromEmail: template.fromEmail,
            listId: template.listId,
            audienceRules: template.audienceRules ?? undefined,
            parentCampaignId: template.id,
            status: "DRAFT",
          },
        });

        await db.campaign.update({ where: { id: template.id }, data: { lastMorningBoostId: entry.id } });
        await db.recurrenceRun.update({ where: { id: run.id }, data: { childCampaignId: child.id } });
        await sendCampaignNow(child.id);
        dispatched++;
      } else {
        // Static recurring content: resend the template's own subject/body as-is.
        const child = await db.campaign.create({
          data: {
            name: `${template.name} — ${scheduledDate.toISOString().slice(0, 10)}`,
            channelType: "EMAIL",
            subject: template.subject,
            htmlBody: template.htmlBody,
            textBody: template.textBody,
            fromName: template.fromName,
            fromEmail: template.fromEmail,
            listId: template.listId,
            audienceRules: template.audienceRules ?? undefined,
            parentCampaignId: template.id,
            status: "DRAFT",
          },
        });
        await db.recurrenceRun.update({ where: { id: run.id }, data: { childCampaignId: child.id } });
        await sendCampaignNow(child.id);
        dispatched++;
      }
    } catch (err) {
      console.error(`[campaign-recurring-dispatch] template ${template.id} failed:`, err);
    }
  }

  return { message: `Dispatched ${dispatched}, skipped ${skipped} of ${templates.length} recurring template${templates.length !== 1 ? "s" : ""}` };
}

// Applications in accepted/onboarding states expire after 30 days of inactivity.
// "Inactivity" = reviewedAt (last admin action) or submittedAt has not advanced in 30+ days.
async function runApplicationExpiration() {
  const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const stale = await db.userApplication.findMany({
    where: {
      status: { in: ["ACCEPTED_ONBOARDING_REQUIRED", "ONBOARDING_IN_PROGRESS", "PAYMENT_PENDING"] },
      OR: [
        { reviewedAt: { lte: cutoff } },
        { reviewedAt: null, submittedAt: { lte: cutoff } },
      ],
    },
    select: { id: true, email: true, name: true, type: true, userId: true },
  });

  let expired = 0;
  for (const app of stale) {
    await db.userApplication.update({
      where: { id: app.id },
      data: { status: "EXPIRED" },
    });

    applyApplicationTags({
      id: app.id,
      email: app.email,
      name: app.name,
      type: app.type,
      status: "EXPIRED",
      userId: app.userId,
    }).catch(() => {});

    try {
      await sendTransactionalEmail({
        to: app.email,
        ...buildApplicationExpiredEmail(app.name, app.type as ApplicationTypeKey),
      });
    } catch (err) {
      console.error(`[application-expiration] Email failed for ${app.id}:`, err);
    }

    expired++;
  }

  return { message: `Expired ${expired} application${expired !== 1 ? "s" : ""}` };
}

// Send 14-day and 7-day reminder emails to accepted/onboarding apps nearing expiration.
// Each app only ever gets one reminder email (tracked via expirationReminderSentAt).
async function runApplicationExpirationReminders(): Promise<{ message: string }> {
  const now = new Date();
  // Expiration = 30 days after reviewedAt (or submittedAt fallback)
  // 14-day reminder window: apps whose clock started 16-30 days ago (14-0 days left)
  // We send at the 14-day mark and the 7-day mark. Track in expirationReminderSentAt.
  // Strategy: find apps where expirationReminderSentAt is null and days-remaining <= 14
  const cutoff30 = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  const cutoff16 = new Date(now.getTime() - 16 * 24 * 60 * 60 * 1000);

  const upcoming = await db.userApplication.findMany({
    where: {
      status: { in: ["ACCEPTED_ONBOARDING_REQUIRED", "ONBOARDING_IN_PROGRESS", "PAYMENT_PENDING"] },
      expirationReminderSentAt: null,
      OR: [
        { reviewedAt: { gte: cutoff30, lte: cutoff16 } },
        { reviewedAt: null, submittedAt: { gte: cutoff30, lte: cutoff16 } },
      ],
    },
    select: { id: true, email: true, name: true, type: true, reviewedAt: true, submittedAt: true },
  });

  let sent = 0;
  for (const app of upcoming) {
    const clockStart = app.reviewedAt ?? app.submittedAt ?? now;
    const expiresAt = new Date(clockStart.getTime() + 30 * 24 * 60 * 60 * 1000);
    const daysLeft = Math.ceil((expiresAt.getTime() - now.getTime()) / (24 * 60 * 60 * 1000));

    if (daysLeft <= 0) continue;

    try {
      await sendTransactionalEmail({
        to: app.email,
        ...buildExpirationReminderEmail(app.name, app.type as ApplicationTypeKey, daysLeft),
      });
      await db.userApplication.update({
        where: { id: app.id },
        data: { expirationReminderSentAt: now },
      });
      sent++;
    } catch (err) {
      console.error(`[expiration-reminders] Failed for ${app.id}:`, err);
    }
  }

  return { message: `Sent ${sent} expiration reminder${sent !== 1 ? "s" : ""}` };
}

// Resend account invites for accepted apps where userId is still null and invite is 7+ days old.
async function runAccountInvitationReminders(): Promise<{ message: string }> {
  const now = new Date();
  const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);

  const apps = await db.userApplication.findMany({
    where: {
      userId: null,
      accountInviteToken: { not: null },
      accountInviteExpiresAt: { gt: now }, // not yet expired
      accountInviteSentAt: { lte: sevenDaysAgo }, // sent 7+ days ago
    },
    select: { id: true, email: true, name: true, type: true },
  });

  let sent = 0;
  for (const app of apps) {
    const newToken = randomBytes(32).toString("hex");
    const newExpiry = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

    await db.userApplication.update({
      where: { id: app.id },
      data: {
        accountInviteToken: newToken,
        accountInviteExpiresAt: newExpiry,
        accountInviteSentAt: now,
      },
    });

    const appType = app.type as ApplicationTypeKey;
    const firstName = (app.name ?? "").split(" ")[0] || "there";
    const role = applicationRoleLabel(appType);
    const inviteUrl = `${APP_URL}/invite/${newToken}`;

    const email =
      (await loadTemplate("account.invitation", { first_name: firstName, role, invite_url: inviteUrl }))
      ?? buildAccountInviteEmail(app.name, appType, inviteUrl);

    try {
      await sendTransactionalEmail({ to: app.email, ...email });
      sent++;
    } catch (err) {
      console.error(`[account-invitation-reminders] Email failed for ${app.id}:`, err);
    }
  }

  return { message: `Sent ${sent} account invitation reminder${sent !== 1 ? "s" : ""}` };
}

async function runAutomationTick(): Promise<{ message: string }> {
  const { tickAutomations } = await import("@/lib/automation");
  const { processed, completed, failed } = await tickAutomations();
  return {
    message: `Automation tick: ${processed} processed, ${completed} completed${failed > 0 ? `, ${failed} failed` : ""}`,
  };
}

async function runExpiredTokenCleanup(): Promise<{ message: string }> {
  const result = await db.verificationToken.deleteMany({
    where: { expires: { lt: new Date() } },
  });
  return { message: `Deleted ${result.count} expired verification token${result.count !== 1 ? "s" : ""}` };
}

// SP-67 Stage 1 — UserMembership.source/GiftCode.membershipDurationDays are new
// columns the local Prisma client doesn't know about yet.
type GiftBackfillMembershipDb = {
  userMembership: {
    findUnique: (a: unknown) => Promise<{ id: string; source: string; status: string } | null>;
    upsert: (a: unknown) => Promise<unknown>;
  };
};

// One-time manual backfill: every GiftCode redeemed before SP-67 shipped WAS
// the free 90-day book promo (confirmed retroactively), so this treats all
// redeemed codes as such and gives each one a real UserMembership row —
// making them participate in the renewal/expiry system going forward.
// Not scheduled — trigger once via ?job=membership-gift-retroactive-backfill&token=CRON_SECRET.
async function runMembershipGiftRetroactiveBackfill(): Promise<{ message: string }> {
  const giftPrice = await db.price.findFirst({
    where: { product: { slug: "free-90-day-book-gift" } },
    select: { id: true },
  });
  if (!giftPrice) {
    return { message: "Gift membership Price (slug free-90-day-book-gift) not found — deploy the SP-67 migration first." };
  }

  const giftCodes = await db.giftCode.findMany({
    where: { redeemedByUserId: { not: null }, redeemedAt: { not: null } },
    select: { redeemedByUserId: true, redeemedAt: true },
  });

  const membershipDb = db as never as GiftBackfillMembershipDb;
  const processedUserIds = new Set<string>();
  let created = 0;
  let downgraded = 0;
  let skipped = 0;

  for (const gc of giftCodes) {
    const userId = gc.redeemedByUserId;
    const redeemedAt = gc.redeemedAt;
    if (!userId || !redeemedAt) {
      skipped++;
      continue;
    }
    if (processedUserIds.has(userId)) {
      // A user who redeemed more than one gift code only gets one UserMembership row (1:1).
      skipped++;
      continue;
    }
    processedUserIds.add(userId);

    const existing = await membershipDb.userMembership.findUnique({ where: { userId } });

    if (existing?.source === "GIFT_CODE") {
      // Already backfilled in a prior run of this job.
      skipped++;
      continue;
    }
    if (
      existing?.source === "STRIPE" &&
      (existing.status === "ACTIVE" || existing.status === "TRIALING")
    ) {
      // Never let a gift-code backfill touch a real, currently-active paid subscription.
      skipped++;
      continue;
    }
    if (existing?.source === "MANUAL_GRANT" && existing.status === "ACTIVE") {
      // Same protection, same reason (SP-77): a manual grant stands in for
      // money already paid on the old platform. If that member later redeems
      // a book gift code, a re-run of this backfill must not overwrite their
      // grant with a 90-day gift row.
      skipped++;
      continue;
    }

    const currentPeriodEnd = new Date(redeemedAt.getTime() + 90 * 24 * 60 * 60 * 1000);
    const isExpired = currentPeriodEnd < new Date();
    const status = isExpired ? "CANCELED" : "ACTIVE";

    await membershipDb.userMembership.upsert({
      where: { userId },
      create: {
        userId,
        priceId: giftPrice.id,
        source: "GIFT_CODE",
        status,
        currentPeriodEnd,
      },
      update: {
        priceId: giftPrice.id,
        source: "GIFT_CODE",
        status,
        currentPeriodEnd,
        stripeSubscriptionId: null,
        cancelAtPeriodEnd: false,
        trialEnd: null,
        updatedAt: new Date(),
      },
    });
    created++;

    if (isExpired) {
      // Mirrors what customer.subscription.deleted already does for expired paid subs.
      await db.user.update({ where: { id: userId }, data: { role: "CONSUMER" } });
      downgraded++;
    }
  }

  return {
    message: `Gift membership backfill complete — created ${created}, downgraded ${downgraded}, skipped ${skipped}`,
  };
}

// SP-67 Stage 3 — renewal30ReminderSentAt/renewal7ReminderSentAt/source are
// new UserMembership columns the local Prisma client doesn't know about yet
// (same situation as GiftBackfillMembershipDb above).
type RenewalMembershipRow = {
  id: string;
  userId: string;
  status: string;
  source: string;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  user: { email: string; name: string | null };
  price: { amount: number; product: { name: string } };
};
type RenewalMembershipDb = {
  userMembership: {
    findMany: (a: unknown) => Promise<RenewalMembershipRow[]>;
    update: (a: unknown) => Promise<unknown>;
    updateMany: (a: unknown) => Promise<{ count: number }>;
  };
};

function renewalFirstName(name: string | null): string {
  return (name ?? "").split(" ")[0] || "there";
}

function formatRenewalDate(d: Date): string {
  return d.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
}

function formatCents(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

// 30/7-day renewal reminders (Stripe-sourced, still auto-renewing) and
// 30/7-day expiring-soon notices (gift-code-sourced, never auto-renew) —
// plus, in the same invocation, expiring out gift memberships whose free
// period has already ended. Combined into one job since this project's
// Vercel Hobby plan can't afford a separate cron slot per tier; all three
// pieces are independently idempotent (guarded by the *ReminderSentAt null
// checks and the source/status filters), so running them together is safe.
async function runMembershipRenewalReminders(): Promise<{ message: string }> {
  const now = new Date();
  const in7d = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
  const in30d = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
  const membershipDb = db as never as RenewalMembershipDb;

  let sent30 = 0;
  let sent7 = 0;
  let giftExpired = 0;

  // ── 30-day tier ──────────────────────────────────────────────────────────
  const due30 = await membershipDb.userMembership.findMany({
    where: {
      renewal30ReminderSentAt: null,
      // ACTIVE only: during a Stripe trial currentPeriodEnd is the trial end,
      // so TRIALING rows would get renewal copy before they've ever been
      // charged. Trial-period messaging belongs to the FULL_TRIAL journey.
      status: "ACTIVE",
      currentPeriodEnd: { gt: in7d, lte: in30d },
      OR: [{ source: "STRIPE", cancelAtPeriodEnd: false }, { source: "GIFT_CODE" }, { source: "MANUAL_GRANT" }],
    },
    include: { user: { select: { email: true, name: true } }, price: { include: { product: true } } },
  });

  for (const m of due30) {
    if (!m.currentPeriodEnd) continue;
    try {
      const firstName = renewalFirstName(m.user.name);
      const renewalDate = formatRenewalDate(m.currentPeriodEnd);

      if (m.source === "STRIPE") {
        const billingUrl = `${APP_URL}/account/billing`;
        const amount = formatCents(m.price.amount);
        const email =
          (await loadTemplate("membership.renewal_reminder_30", {
            first_name: firstName,
            plan_name: m.price.product.name,
            renewal_date: renewalDate,
            amount,
            billing_url: billingUrl,
          })) ?? buildRenewalReminder30Email(m.user.name, m.price.product.name, renewalDate, amount, billingUrl);
        await sendTransactionalEmail({ to: m.user.email, ...email });
      } else if (m.source === "MANUAL_GRANT") {
        // Kept off the gift-code copy on purpose: that one upsells to paid,
        // which reads wrong for someone who already paid us elsewhere.
        const contactUrl = `${APP_URL}/contact`;
        const email =
          (await loadTemplate("membership.manual_grant_expiring_30", {
            first_name: firstName,
            plan_name: m.price.product.name,
            renewal_date: renewalDate,
            contact_url: contactUrl,
          })) ?? buildManualGrantExpiring30Email(m.user.name, m.price.product.name, renewalDate, contactUrl);
        await sendTransactionalEmail({ to: m.user.email, ...email });
      } else {
        const upgradeUrl = `${APP_URL}/join`;
        const email =
          (await loadTemplate("membership.gift_expiring_30", {
            first_name: firstName,
            renewal_date: renewalDate,
            upgrade_url: upgradeUrl,
          })) ?? buildGiftExpiring30Email(m.user.name, renewalDate, upgradeUrl);
        await sendTransactionalEmail({ to: m.user.email, ...email });
      }
    } catch (err) {
      console.error(`[membership-renewal-reminders] 30-day email failed for membership ${m.id}:`, err);
    } finally {
      await membershipDb.userMembership.update({
        where: { id: m.id },
        data: { renewal30ReminderSentAt: now },
      });
      sent30++;
    }
  }

  // ── 7-day tier ───────────────────────────────────────────────────────────
  const due7 = await membershipDb.userMembership.findMany({
    where: {
      renewal7ReminderSentAt: null,
      status: "ACTIVE",
      currentPeriodEnd: { gt: now, lte: in7d },
      OR: [{ source: "STRIPE", cancelAtPeriodEnd: false }, { source: "GIFT_CODE" }, { source: "MANUAL_GRANT" }],
    },
    include: { user: { select: { email: true, name: true } }, price: { include: { product: true } } },
  });

  for (const m of due7) {
    if (!m.currentPeriodEnd) continue;
    try {
      const firstName = renewalFirstName(m.user.name);
      const renewalDate = formatRenewalDate(m.currentPeriodEnd);

      if (m.source === "STRIPE") {
        const billingUrl = `${APP_URL}/account/billing`;
        const amount = formatCents(m.price.amount);
        const email =
          (await loadTemplate("membership.renewal_reminder_7", {
            first_name: firstName,
            plan_name: m.price.product.name,
            renewal_date: renewalDate,
            amount,
            billing_url: billingUrl,
          })) ?? buildRenewalReminder7Email(m.user.name, m.price.product.name, renewalDate, amount, billingUrl);
        await sendTransactionalEmail({ to: m.user.email, ...email });
      } else if (m.source === "MANUAL_GRANT") {
        const contactUrl = `${APP_URL}/contact`;
        const email =
          (await loadTemplate("membership.manual_grant_expiring_7", {
            first_name: firstName,
            plan_name: m.price.product.name,
            renewal_date: renewalDate,
            contact_url: contactUrl,
          })) ?? buildManualGrantExpiring7Email(m.user.name, m.price.product.name, renewalDate, contactUrl);
        await sendTransactionalEmail({ to: m.user.email, ...email });
      } else {
        const upgradeUrl = `${APP_URL}/join`;
        const email =
          (await loadTemplate("membership.gift_expiring_7", {
            first_name: firstName,
            renewal_date: renewalDate,
            upgrade_url: upgradeUrl,
          })) ?? buildGiftExpiring7Email(m.user.name, renewalDate, upgradeUrl);
        await sendTransactionalEmail({ to: m.user.email, ...email });
      }
    } catch (err) {
      console.error(`[membership-renewal-reminders] 7-day email failed for membership ${m.id}:`, err);
    } finally {
      await membershipDb.userMembership.update({
        where: { id: m.id },
        data: { renewal7ReminderSentAt: now },
      });
      sent7++;
    }
  }

  // ── Non-Stripe expiry enforcement ───────────────────────────────────────
  // Mirrors what customer.subscription.deleted already does for the Stripe
  // path (same two writes, same role value) — this is the actual expiry
  // enforcement for memberships with no Stripe subscription behind them: the
  // free 90-day book gift, and (SP-77) admin manual grants. Both are told
  // above that their access ends on currentPeriodEnd, so something has to
  // actually end it. An open-ended grant (currentPeriodEnd null) never
  // matches the range filter and is left alone.
  const expiredGifts = await membershipDb.userMembership.findMany({
    where: {
      source: { in: ["GIFT_CODE", "MANUAL_GRANT"] },
      status: "ACTIVE",
      currentPeriodEnd: { lt: now },
    },
    include: { user: { select: { email: true, name: true } }, price: { include: { product: true } } },
  });

  for (const m of expiredGifts) {
    try {
      await membershipDb.userMembership.update({
        where: { id: m.id },
        data: { status: "CANCELED" },
      });
      await db.user.update({ where: { id: m.userId }, data: { role: "CONSUMER" } });
      giftExpired++;
    } catch (err) {
      console.error(`[membership-renewal-reminders] gift expiry failed for membership ${m.id}:`, err);
    }
  }

  return {
    message: `30-day: ${sent30} sent, 7-day: ${sent7} sent, non-Stripe expired: ${giftExpired}`,
  };
}

// Sole driver of forward progress for any campaign send that didn't finish
// within its first invocation — whether paused for the hourly send-rate cap
// or just out of time budget (see send-campaign.ts). Deliberately
// unconditional (no staleness check): it resumes every SENDING campaign with
// QUEUED sends, every hour, regardless of why it paused, and correctly
// no-ops (stays paused) if the cap is still exhausted when it runs. There is
// intentionally no destructive "give up and delete" fallback anywhere in
// this file — see /Users/john.shaw/.claude/plans/soft-chasing-willow.md for
// why a prior version of this cleanup silently dropped most of a real
// campaign's audience.
async function runCampaignSendHourlyResume(): Promise<{ message: string }> {
  const paused = await db.campaign.findMany({
    where: { status: "SENDING", sends: { some: { status: "QUEUED" } } },
    select: { id: true },
  });

  // Provider campaigns share the campaigns@ mailbox and its hourly budget, so
  // they resume on this same tick rather than getting their own cron entry —
  // one sweep, one budget, no two schedules racing each other for slots.
  const pausedProvider = await findPausedProviderCampaigns();

  if (paused.length === 0 && pausedProvider.length === 0) {
    return { message: "No paused campaigns with queued sends" };
  }

  let resumed = 0;
  for (const c of paused) {
    try {
      await continueCampaignSend(c.id);
      resumed++;
    } catch (err) {
      console.error(`[campaign-send-hourly-resume] campaign ${c.id} failed:`, err);
    }
  }

  let providerResumed = 0;
  for (const id of pausedProvider) {
    try {
      await continueProviderCampaignSend(id);
      providerResumed++;
    } catch (err) {
      console.error(`[campaign-send-hourly-resume] provider campaign ${id} failed:`, err);
    }
  }

  return {
    message: `Attempted resume on ${resumed} of ${paused.length} paused campaign${paused.length !== 1 ? "s" : ""}`
      + `, ${providerResumed} of ${pausedProvider.length} paused provider campaign${pausedProvider.length !== 1 ? "s" : ""}`,
  };
}

// Standing safety net, not just a one-time backfill: every known
// User<->Contact gap (admin verify-email, admin-invite claim, public
// subscribe-before-registering, CSV import) has its own targeted fix at
// the call site, but this catches any of those AND anything not yet
// discovered, daily, so a registered user can never again go unlinked
// from the CRM indefinitely the way aplacito@vssus.com did for weeks.
async function runCrmReconciliation(): Promise<{ message: string }> {
  const orphanUsers = await db.user.findMany({
    where: { crmContact: null },
    select: { id: true, email: true, name: true },
  });
  let usersLinked = 0;
  for (const u of orphanUsers) {
    try {
      await ensureContactForUser(u.id, u.email, u.name, "cron_reconciliation");
      usersLinked++;
    } catch (err) {
      console.error(`[reconcile-crm] failed to link user ${u.id}:`, err);
    }
  }

  const unlinkedContacts = await db.contact.findMany({
    where: { userId: null },
    select: { id: true, email: true },
  });
  let contactsLinked = 0;
  if (unlinkedContacts.length > 0) {
    const matchingUsers = await db.user.findMany({
      where: { email: { in: unlinkedContacts.map((c) => c.email) } },
      select: { id: true, email: true },
    });
    const userIdByEmail = Object.fromEntries(matchingUsers.map((u) => [u.email, u.id]));
    for (const c of unlinkedContacts) {
      const userId = userIdByEmail[c.email];
      if (!userId) continue;
      try {
        await db.contact.update({ where: { id: c.id }, data: { userId } });
        contactsLinked++;
      } catch (err) {
        console.error(`[reconcile-crm] failed to link contact ${c.id}:`, err);
      }
    }
  }

  return { message: `Reconciled ${usersLinked} orphaned user(s), linked ${contactsLinked} previously-unlinked contact(s)` };
}

// Source tag used ONLY by the trial.fixernation.org landing page's Morning
// Boost signup (see src/pages/trial-landing.tsx) -- this is the sole
// identifier that scopes this sweep to those sign-ups specifically. Never
// reuse this source string for a regular self-service Morning Boost
// opt-in (e.g. /account), or this job will auto-unsubscribe a real member
// after 30 days.
const MORNING_BOOST_TRIAL_SOURCE = "trial_landing_30day";
const MORNING_BOOST_TRIAL_DAYS = 30;

// Morning Boost has no built-in expiry concept -- consent is permanent
// until someone unsubscribes. The trial landing page's "30 days of
// Morning Boosts" offer needs one, so this sweep finds contacts who
// opted in via that specific source more than 30 days ago and opts them
// out, which also removes them from the Morning Boost ContactList
// (setConsent's own sync). Scoped tightly to MORNING_BOOST_TRIAL_SOURCE so
// a real member's permanent opt-in (via /account) is never touched.
async function runMorningBoostTrialExpiry(): Promise<{ message: string }> {
  const cutoff = new Date(Date.now() - MORNING_BOOST_TRIAL_DAYS * 24 * 60 * 60 * 1000);

  const expired = await db.contactConsent.findMany({
    where: {
      topic: "MORNING_BOOST",
      optedIn: true,
      source: MORNING_BOOST_TRIAL_SOURCE,
      optedInAt: { lte: cutoff },
    },
    select: { contactId: true },
  });

  let expiredCount = 0;
  for (const row of expired) {
    try {
      await setConsent(row.contactId, "MORNING_BOOST", false, "trial_landing_30day_expired");
      expiredCount++;
    } catch (err) {
      console.error(`[morning-boost-trial-expiry] failed to expire contact ${row.contactId}:`, err);
    }
  }

  return { message: `Expired ${expiredCount} of ${expired.length} 30-day Morning Boost trial sign-up(s)` };
}

// Fixer Nation Insights: delete analytics rows past their retention window.
// Runs even when collection is switched off, so old data still ages out.
async function runAnalyticsMaintenance(): Promise<{ message: string }> {
  clearConfigCache();
  const config = await loadAnalyticsConfig(db);
  const r = await purgeExpired(db, config);
  const parts = `presence ${r.presence}, minutes ${r.presenceMinutes}, events ${r.events}, sessions ${r.sessions}, visitors ${r.visitors}, failures ${r.failures}, summaries ${r.summaries}, ip addresses erased ${r.ips}`;
  return { message: `Analytics cleanup removed: ${parts}${r.timedOut ? " (stopped at time budget, will continue next run)" : ""}` };
}

// Fixer Nation Insights: keep the daily summary table current (see rollup.ts).
async function runAnalyticsRollup(): Promise<{ message: string }> {
  clearConfigCache();
  const config = await loadAnalyticsConfig(db);
  const r = await runRollup(db, config);
  return { message: r.firstDay ? `Analytics summaries refreshed for ${r.days} day(s) since ${r.firstDay}${r.timedOut ? " (stopped at time budget, will continue next run)" : ""}` : "No analytics visits yet" };
}

// Fixer Nation Insights: the weekly summary email. Does nothing until a Super
// Admin adds recipients in Analytics Settings (see weekly-summary.ts).
async function runAnalyticsWeeklySummary(): Promise<{ message: string }> {
  clearConfigCache();
  const config = await loadAnalyticsConfig(db);
  const r = await runWeeklySummary(
    db, config, new Date(),
    async (to, mail) => { await sendTransactionalEmail({ to, subject: mail.subject, html: mail.html, text: mail.text }); },
    siteOrigin(),
  );
  return { message: r.message };
}

// Daily. First gives back stock and booked times held by checkouts nobody paid for, asking Stripe about each. Then it
// records card fees whose event never came, marks shipped marketplace orders as delivered and finishes anything left open, then pays sellers when the
// weekly payout day has come, unless payouts are paused. It doesn't look at the marketplace switches. With no orders it never calls Stripe.
async function runMarketSweep(): Promise<{ message: string }> {
  const { held, bookings, overdue, fees, sweep: r } = await runMoneyJob();
  const reserves = r.reservesReleased > 0 ? `${r.reservesReleased} reserves released; ` : "";
  const payouts = r.paused ? "paused" : r.payoutsRan ? `${r.paid} paid, ${r.failed} failed, ${r.waiting} waiting${r.more ? ", more to do" : ""}` : "not a payout day";
  return { message: `Marketplace: ${held ? `${held.released} holds released` : "holds not checked"}; ${bookings ? `${bookings.unpaid} balances not paid${bookings.left > 0 ? `, ${bookings.left} not settled` : ""}` : "bookings not checked"}; ${overdue ? `${overdue.alerted} bookings with no outcome reported` : "overdue bookings not checked"}; ${fees ? `${fees.settled} late card fees recorded${fees.failed > 0 ? `, ${fees.failed} failed` : ""}` : "card fees not checked"}; ${r.delivery.delivered} delivered; ${reserves}payouts: ${payouts}` };
}

// Nightly, also while the marketplace is off. Compares yesterday (UTC) in the ledger with Stripe, then any earlier day that was never fully
// checked. It only reports, and every try is saved. The job fails when a check couldn't finish, so somebody sees it here as well.
async function runMarketReconcile(): Promise<{ message: string }> {
  const { state, problems } = await reconcileYesterday();
  const message = `Ledger check: ${state.replace(/_/g, " ")}${problems > 0 ? ` (${problems})` : ""}`;
  if (state === "incomplete") throw new Error(message);
  return { message };
}

// Daily. Marks seller licenses and insurance past their day as expired, and sends the 30 and 7 day reminders. Badges are
// judged again whenever a page is read, so a missed run never leaves a stale one. It hides nothing and cancels nothing.
async function runMarketCredentials(): Promise<{ message: string }> {
  const r = await runCredentialSweep();
  return { message: `Credentials: ${r.expired} expired, ${r.warned30} warned at 30 days, ${r.warned7} warned at 7 days, ${r.needAttention} listings need a credential${r.more ? ", more to do" : ""}` };
}

// Hourly. Settles cases an admin decided once their refund has finished, also while the marketplace is off. While it's on, it
// sends cases the seller didn't answer in time to our team. It never decides on a refund. It can
// complete one a Super Admin approved, if it was saved before it was cut off: it looks for it in Stripe before sending it.
// It also warns admins about bank disputes whose deadline is close, because once a day would be too late for that. If that breaks, the rest still runs and the job fails at the end.
// Then it sends booking reminders, unless the marketplace or bookings are off, and asks buyers to review what they got, unless the marketplace
// or a review policy value is off. Those go out even if the cases failed, and never fail the job.
async function runMarketCases(): Promise<{ message: string }> {
  let reminders: ReminderReport | null = null;
  let reviews: RequestReport | null = null;
  let cases: Awaited<ReturnType<typeof sweepMarketCases>>;
  try {
    cases = await sweepMarketCases();
  } finally {
    reminders = await tryRemindAboutBookings();
    reviews = await tryRequestReviews();
  }
  const asked = !reviews ? "review requests not checked" : reviews.off ? "reviews off, no review requests sent" : `${reviews.asked} review requests, ${reviews.failed} failed${reviews.more ? ", more to do" : ""}`;
  const message = `${cases.message}; bookings: ${!reminders ? "reminders not checked" : reminders.off ? "off, no reminders sent" : `${reminders.reminded} reminded, ${reminders.asked} sellers asked how it went, ${reminders.failed} failed${reminders.more ? ", more to do" : ""}`}; ${asked}`;
  // Everything else is done by now, so the job can fail for this and somebody sees it.
  if (cases.alertError) throw new Error(`${message}; dispute deadlines not checked: ${cases.alertError}`);
  return { message };
}

async function sweepMarketCases(): Promise<{ message: string; alertError: string | null }> {
  let alerts = 0;
  let alertError: string | null = null;
  try {
    alerts = await alertChargebackDeadlines();
  } catch (err) {
    alertError = err instanceof Error ? err.message : String(err);
    console.error("[cron] market-cases couldn't check the dispute deadlines:", err);
  }
  const d = await resumeDecisions();
  const r = await sweepCases();
  const settled = `${d.settled} settled, ${d.failed} couldn't be finished${alerts > 0 ? `, ${alerts} dispute deadlines close` : ""}`;
  const message = r.off ? `Cases: ${settled}. The marketplace is off, so nothing else was looked at` : `Cases: ${settled}, ${r.escalated} sent to an admin, ${r.reminded} returns waiting, ${r.failed} failed${r.more ? ", more to do" : ""}`;
  return { message, alertError };
}

// Daily, also while the marketplace is off. Reads every marketplace dispute from Stripe again, in case an event never came, and
// finishes what follows for the money. It never answers a dispute. With no marketplace payments it never calls Stripe.
async function runMarketChargebacks(): Promise<{ message: string }> {
  const alerts = await alertChargebackDeadlines();
  const r = await syncAllChargebacks(getGateway);
  if (r.failed > 0) throw new Error(`Disputes: ${r.synced} synced, ${r.failed} failed`);
  return { message: `Disputes: ${r.synced} synced${r.more ? ", more to do" : ""}, ${alerts} deadlines close` };
}

// Daily, also while the marketplace is off. Works out every seller's scorecard for the last 90 days, then deals with orders
// nobody shipped in time. Scorecards only read, and do nothing until the scorecard values are set on the policy screen. The
// overdue part warns sellers and cancels only if "cancel orders a seller never ships" is on, after a warning, and never an
// order with a tracking number. Either part failing doesn't stop the other.
async function runMarketScorecards(): Promise<{ message: string }> {
  let cards = "not run";
  let overdue = "not run";
  let failed = false;
  try {
    const r = await runScorecards();
    cards = r.off ? "off until the scorecard values are set" : `${r.computed} computed, ${r.failed} failed${r.more ? ", more to do" : ""}`;
    if (r.failed > 0) failed = true;
  } catch (err) {
    cards = "failed";
    failed = true;
    console.error("[market] scorecards:", err instanceof Error ? err.name : "error");
  }
  try {
    const s = await runOverdueSweep({ loadGateway: getGateway });
    overdue = s.off ? "canceling or the marketplace is off" : `${s.warned} warned, ${s.waiting} waiting, ${s.canceled} canceled, ${s.skipped} left for an admin, ${s.failed} failed${s.more ? ", more to do" : ""}`;
    if (s.failed > 0) failed = true;
  } catch (err) {
    overdue = "failed";
    failed = true;
    console.error("[market] overdue sweep:", err instanceof Error ? err.name : "error");
  }
  const message = `Scorecards: ${cards}; overdue orders: ${overdue}`;
  if (failed) throw new Error(message);
  return { message };
}

const JOBS: Record<string, JobHandler> = {
  "health-check": async () => ({ message: "Health check OK" }),
  "campaign-scheduler": runCampaignScheduler,
  "campaign-recurring-dispatch": runCampaignRecurringDispatch,
  "automation-tick": runAutomationTick,
  "application-expiration": runApplicationExpiration,
  "application-expiration-reminders": runApplicationExpirationReminders,
  "account-invitation-reminders": runAccountInvitationReminders,
  "expired-token-cleanup": runExpiredTokenCleanup,
  "membership-gift-retroactive-backfill": runMembershipGiftRetroactiveBackfill,
  "membership-renewal-reminders": runMembershipRenewalReminders,
  "campaign-send-hourly-resume": runCampaignSendHourlyResume,
  "reconcile-crm": runCrmReconciliation,
  "morning-boost-trial-expiry": runMorningBoostTrialExpiry,
  "analytics-maintenance": runAnalyticsMaintenance,
  "analytics-rollup": runAnalyticsRollup,
  "analytics-weekly-summary": runAnalyticsWeeklySummary,
  "market-sweep": runMarketSweep,
  "market-reconcile": runMarketReconcile,
  "market-credentials": runMarketCredentials,
  "market-cases": runMarketCases,
  "market-chargebacks": runMarketChargebacks,
  "market-scorecards": runMarketScorecards,
};

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (process.env.VERCEL_ENV === "preview") {
    return res.status(503).json({ error: "Scheduled jobs are disabled in Preview." });
  }
  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const jobKey = req.query.job as string | undefined;

  // Accept token via Authorization: Bearer header (Vercel Cron) or ?token= query param (legacy)
  const authHeader = req.headers.authorization;
  const bearerToken = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : undefined;
  const queryToken = req.query.token as string | undefined;
  const token = bearerToken ?? queryToken;

  const expected = process.env.CRON_SECRET;
  if (!expected || token !== expected) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  if (!jobKey) {
    return res.status(400).json({ error: "Missing ?job= parameter" });
  }

  const jobHandler = JOBS[jobKey];
  if (!jobHandler) {
    return res.status(404).json({ error: `Unknown job: ${jobKey}` });
  }

  const runId = randomUUID();
  const now = new Date();
  const staleThreshold = new Date(now.getTime() - LOCK_TIMEOUT_MS);

  const existing = await db.cronJob.findUnique({ where: { key: jobKey } });

  if (
    existing?.status === "RUNNING" &&
    existing.lockedAt &&
    existing.lockedAt > staleThreshold
  ) {
    return res.status(200).json({
      skipped: true,
      reason: "Job is already running",
      lockedBy: existing.lockedBy,
    });
  }

  if (existing?.lastRunAt) {
    const hoursSince =
      (now.getTime() - existing.lastRunAt.getTime()) / 1000 / 60 / 60;
    if (hoursSince > 25) {
      console.warn(`[cron] ${jobKey} missed run — last ran ${hoursSince.toFixed(1)}h ago`);
    }
  }

  await db.cronJob.upsert({
    where: { key: jobKey },
    create: {
      key: jobKey,
      status: "RUNNING",
      lockedAt: now,
      lockedBy: runId,
      startedAt: now,
    },
    update: {
      status: "RUNNING",
      lockedAt: now,
      lockedBy: runId,
      startedAt: now,
      errorMessage: null,
    },
  });

  try {
    const result = await jobHandler();

    await db.cronJob.update({
      where: { key: jobKey },
      data: {
        status: "COMPLETED",
        finishedAt: new Date(),
        lastRunAt: new Date(),
        runCount: { increment: 1 },
        lockedAt: null,
        lockedBy: null,
      },
    });

    return res.status(200).json({ ok: true, job: jobKey, runId, ...result });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[cron] ${jobKey} failed:`, err);

    await db.cronJob.update({
      where: { key: jobKey },
      data: {
        status: "FAILED",
        finishedAt: new Date(),
        errorMessage: message,
        runCount: { increment: 1 },
        lockedAt: null,
        lockedBy: null,
      },
    });

    return res.status(500).json({ ok: false, job: jobKey, error: message });
  }
}
