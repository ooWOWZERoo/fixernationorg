import { siteOrigin } from "@/lib/site-origin";
import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { db } from "@/lib/db";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { setConsent } from "@/lib/contacts";
import { enrollInJourneys } from "@/lib/automation";
import { MB_TRIAL_SOURCE, MB_TRIAL_TAG } from "@/lib/trial-automation";
import { sendMorningBoostEmail } from "@/lib/email";
import { buildMorningBoostWelcomeEmail } from "@/lib/emails/morning-boost-welcome";
import { makeUnsubUrl } from "@/lib/unsub-token";
import { trackOutcome } from "@/lib/analytics/track-outcome";

type MembershipStatusDb = {
  userMembership: {
    findUnique: (a: unknown) => Promise<{ status: string } | null>;
  };
};

const schema = z.object({
  email: z.string().email(),
  firstName: z.string().optional(),
  lastName: z.string().optional(),
  topic: z.enum(["MORNING_BOOST", "CAMPAIGNS", "NEWSLETTERS", "PRODUCT_UPDATES"]).optional(),
  source: z.string().optional(),
  _hp: z.string().optional(),
});

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }

  // Honeypot: silently succeed if bot filled in the hidden field
  if (req.body?._hp) return res.status(200).json({ ok: true });

  const rl = await checkRateLimit(`sub:${getClientIp(req)}`, 15, 60 * 60 * 1000);
  if (!rl.allowed) {
    return res.status(429).json({ error: "Too many requests. Please try again later." });
  }

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const { email, firstName, lastName, topic, source } = parsed.data;

  // Welcome email goes to a trial-landing signup only the first time they opt
  // in to Morning Boost -- a repeat submit from an already-subscribed address
  // must not send it again.
  const priorMbConsent = source === MB_TRIAL_SOURCE
    ? await db.contactConsent.findFirst({
        where: { topic: "MORNING_BOOST", optedIn: true, contact: { email } },
        select: { id: true },
      })
    : null;

  // Upsert contact — name fields only set on create; never overwrite an existing contact's name
  const contact = await db.contact.upsert({
    where: { email },
    create: { email, firstName, lastName, source: source ?? "subscribe" },
    update: {},
  });

  // If this email already belongs to a registered platform User, link them
  // — otherwise a member who subscribes via this public form before (or
  // instead of) registering ends up with a permanently unlinked CRM record
  // even after they do sign up, since nothing else ever revisits this row.
  let linkedUserId = contact.userId;
  if (!contact.userId) {
    const existingUser = await db.user.findUnique({ where: { email }, select: { id: true } });
    if (existingUser) {
      linkedUserId = existingUser.id;
      await db.contact.update({ where: { id: contact.id }, data: { userId: existingUser.id } }).catch(() => {});
    }
  }

  // Attribution: only set on first touch (upsert with no-op update preserves original)
  db.contactAttribution.upsert({
    where: { contactId: contact.id },
    create: { contactId: contact.id, source: "SUBSCRIBE_FORM" },
    update: {},
  }).catch(() => {});

  // Add to "Newsletter Subscribers" list — find-or-create the list, then upsert membership
  (async () => {
    let list = await db.contactList.findFirst({
      where: { name: "Newsletter Subscribers", ownerType: "FN_ADMIN" },
    });
    if (!list) {
      try {
        list = await db.contactList.create({
          data: { name: "Newsletter Subscribers", ownerType: "FN_ADMIN" },
        });
      } catch {
        list = await db.contactList.findFirst({
          where: { name: "Newsletter Subscribers", ownerType: "FN_ADMIN" },
        });
      }
    }
    if (list) {
      await db.contactListMember.upsert({
        where: { listId_contactId: { listId: list.id, contactId: contact.id } },
        create: { listId: list.id, contactId: contact.id },
        update: {},
      });
    }
  })().catch(() => {});

  // Default to general NEWSLETTERS consent when no specific topic is given.
  await setConsent(contact.id, topic ?? "NEWSLETTERS", true, source ?? "subscribe");

  // Insights counts general newsletter signups only, matching the signup count it reports from consent records.
  if ((topic ?? "NEWSLETTERS") === "NEWSLETTERS") {
    await trackOutcome({ name: "newsletter_subscribed", sourceKey: contact.id, req, userId: linkedUserId, email });
  }

  // Tag + enroll directly rather than going through the admin CRM's
  // add-tag route (the only other place TAG_ADDED enrollment fires) —
  // this is the real signup surface the "newsletter_signup" automation
  // template is meant to fire from.
  const NEWSLETTER_TAG = "newsletter-subscriber";
  db.contactTag.upsert({
    where: { contactId_tag: { contactId: contact.id, tag: NEWSLETTER_TAG } },
    create: { contactId: contact.id, tag: NEWSLETTER_TAG },
    update: {},
  }).then(() =>
    enrollInJourneys({ trigger: "TAG_ADDED", contactId: contact.id, triggerConfig: { tag: NEWSLETTER_TAG } })
  ).catch(() => {});

  // 30-day Morning Boost trial signup (trial.fixernation.org) -> MB_ONLY
  // membership-invitation journey. Its own tag, gated on this one source,
  // so the general newsletter tag above can never pull other subscribers
  // into it. Anyone already trialing or holding a membership is skipped --
  // they shouldn't get trial sales prompts.
  if (source === MB_TRIAL_SOURCE) {
    // Awaited (not fire-and-forget): serverless may freeze the function once
    // the response is sent, which can silently drop enrollment work.
    await (async () => {
      if (linkedUserId) {
        const membership = await (db as never as MembershipStatusDb).userMembership.findUnique({
          where: { userId: linkedUserId },
        });
        if (membership && (membership.status === "ACTIVE" || membership.status === "TRIALING")) return;
      }
      await db.contactTag.upsert({
        where: { contactId_tag: { contactId: contact.id, tag: MB_TRIAL_TAG } },
        create: { contactId: contact.id, tag: MB_TRIAL_TAG },
        update: {},
      });
      await enrollInJourneys({ trigger: "TAG_ADDED", contactId: contact.id, triggerConfig: { tag: MB_TRIAL_TAG } });
    })().catch(() => {});
  }

  if (source === MB_TRIAL_SOURCE && !priorMbConsent) {
    try {
      const welcome = buildMorningBoostWelcomeEmail(
        contact.firstName ?? firstName,
        makeUnsubUrl(contact.id, siteOrigin(), "MORNING_BOOST")
      );
      // Failures are recorded centrally by sendEmail's deliver(); the visitor is
      // still signed up, so don't fail the request over a delivery problem.
      await sendMorningBoostEmail({ to: email, ...welcome });
    } catch (err) {
      console.error("[subscribe] Morning Boost welcome email failed:", err);
    }
  }

  return res.status(200).json({ ok: true });
}
