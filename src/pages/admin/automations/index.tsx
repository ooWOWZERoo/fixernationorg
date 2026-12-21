import { useState } from "react";
import { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import Link from "next/link";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { InsightPanel } from "@/components/dashboard/parts";
import { automationInsights } from "@/lib/insights/automations";
import type { NextPageWithLayout } from "@/types/next";

const TRIGGER_LABELS: Record<string, string> = {
  MANUAL: "Manual",
  SIGNUP: "User signup",
  ROLE_CHANGE: "Role change",
  TAG_ADDED: "Tag added",
  APPLICATION_ACCEPTED: "Application accepted",
  GROUP_JOIN: "Group join",
  EVENT_RSVP: "Event RSVP",
  LOYALTY_MILESTONE: "Loyalty milestone",
  CHALLENGE_ENROLLED: "Challenge enrolled",
  CHALLENGE_COMPLETED: "Challenge completed",
  PATHWAY_COMPLETED: "Pathway completed",
  DAILY_CHECKIN_STREAK: "Daily check-in streak",
  RECOGNITION_RECEIVED: "Recognition received",
  BRAIN_BUILDER_MILESTONE: "Brain Builder milestone",
  TRIAL_STARTED: "Membership trial started",
};

const TEMPLATE_CATEGORIES: { key: string; label: string }[] = [
  { key: "lead", label: "Lead generation" },
  { key: "cart", label: "Membership checkout" },
  { key: "books", label: "Digital guides" },
  { key: "curriculum", label: "Challenges & games" },
  { key: "marketing", label: "Marketing" },
  { key: "success", label: "Customer success" },
  { key: "payments", label: "Payments & ops" },
  { key: "trial", label: "Free trial" },
];

const JOURNEY_TEMPLATES = [
  {
    id: "welcome",
    name: "Welcome series",
    trigger: "SIGNUP",
    stepCount: 5,
    cat: "lead",
    description: "3 emails over 4 days for new signups.",
  },
  {
    id: "loyalty_milestone",
    name: "Loyalty milestone reward",
    trigger: "LOYALTY_MILESTONE",
    stepCount: 2,
    cat: "success",
    description: "Email + tag when a member hits 100 points.",
  },
  {
    id: "event_followup",
    name: "Event follow-up",
    trigger: "EVENT_RSVP",
    stepCount: 3,
    cat: "marketing",
    description: "Confirmation + reminder after RSVP.",
  },
  {
    id: "member_onboarding",
    name: "New member onboarding",
    trigger: "APPLICATION_ACCEPTED",
    stepCount: 5,
    cat: "success",
    description: "4 emails over 7 days for newly accepted members.",
  },

  // Lead generation
  {
    id: "newsletter_signup",
    name: "Newsletter signup welcome",
    trigger: "TAG_ADDED",
    stepCount: 1,
    cat: "lead",
    description: "Welcome contacts who join the newsletter list specifically.",
  },
  {
    id: "resource_followup",
    name: "Free resource follow-up",
    trigger: "MANUAL",
    stepCount: 1,
    cat: "lead",
    description: "Follow up after a contact downloads a resource.",
  },
  {
    id: "signup_recovery",
    name: "Abandoned signup recovery",
    trigger: "MANUAL",
    stepCount: 1,
    cat: "lead",
    description: "Nudge someone who started signing up but never finished.",
  },

  // Membership checkout
  {
    id: "membership_checkout_nudge_1h",
    name: "Membership checkout — 1 hour nudge",
    trigger: "MANUAL",
    stepCount: 1,
    cat: "cart",
    description: "Quick nudge for an unfinished membership checkout.",
  },
  {
    id: "membership_checkout_followup_24h",
    name: "Membership checkout — 24 hour follow-up",
    trigger: "MANUAL",
    stepCount: 1,
    cat: "cart",
    description: "Follow up a day after checkout was left unfinished.",
  },
  {
    id: "membership_checkout_final_notice_72h",
    name: "Membership checkout — final notice",
    trigger: "MANUAL",
    stepCount: 1,
    cat: "cart",
    description: "Last-chance nudge 72 hours after checkout was abandoned.",
  },
  {
    id: "membership_checkout_started",
    name: "Membership checkout started",
    trigger: "MANUAL",
    stepCount: 1,
    cat: "cart",
    description: "Encourage someone who opened checkout to finish it.",
  },
  {
    id: "membership_payment_failed_signup",
    name: "Membership signup payment failed",
    trigger: "MANUAL",
    stepCount: 1,
    cat: "cart",
    description: "Recovery email when a new member's card is declined.",
  },
  {
    id: "membership_signup_confirmation_upsell",
    name: "Membership confirmation + upgrade",
    trigger: "MANUAL",
    stepCount: 1,
    cat: "cart",
    description: "Confirm signup and point toward the annual plan.",
  },

  // Book-gift redemption (real: /api/redeem.ts, ROLE_CHANGE + source=GIFT_CODE)
  {
    id: "book_gift_redeemed",
    name: "Book gift membership redeemed",
    trigger: "ROLE_CHANGE",
    stepCount: 3,
    cat: "books",
    description: "Thank a reader for redeeming their book's free 90-day membership, then ask for feedback a week later.",
  },
  {
    id: "book_related_recommendation",
    name: "Related book recommendation",
    trigger: "MANUAL",
    stepCount: 1,
    cat: "books",
    description: "Suggest another Fixer Nation book to a past redeemer.",
  },
  {
    id: "book_new_release_announcement",
    name: "New book release announcement",
    trigger: "MANUAL",
    stepCount: 1,
    cat: "books",
    description: "Announce a new Fixer Nation book to past book-gift redeemers.",
  },
  // Direct on-site book purchase (real: create-book-session.ts + webhooks/stripe.ts, BOOK_PURCHASED)
  {
    id: "book_purchased",
    name: "Book order confirmation",
    trigger: "BOOK_PURCHASED",
    stepCount: 1,
    cat: "books",
    description: "Order-receipt email after a direct on-site book purchase.",
  },

  // Challenges & games
  {
    id: "challenge_published_alert",
    name: "New challenge published alert",
    trigger: "MANUAL",
    stepCount: 1,
    cat: "curriculum",
    description: "Announce a newly published Challenge.",
  },
  {
    id: "challenge_access_granted",
    name: "Challenge access granted",
    trigger: "CHALLENGE_ENROLLED",
    stepCount: 1,
    cat: "curriculum",
    description: "Confirm a Challenge enrollment right after a member enrolls.",
  },
  {
    id: "challenge_incomplete_nudge_48h",
    name: "Incomplete challenge nudge (48h)",
    trigger: "MANUAL",
    stepCount: 1,
    cat: "curriculum",
    description: "Nudge a member who's gone quiet on their Challenge.",
  },
  {
    id: "brain_game_completion_ack",
    name: "Brain game completion acknowledgment",
    trigger: "MANUAL",
    stepCount: 1,
    cat: "curriculum",
    description: "Acknowledge a completed Tune Your Brain session.",
  },
  {
    id: "challenge_completed",
    name: "Challenge completed",
    trigger: "CHALLENGE_COMPLETED",
    stepCount: 3,
    cat: "curriculum",
    description: "Congratulate a member for finishing a Challenge, then suggest what's next a couple of days later.",
  },
  {
    id: "challenge_bundle_suggestion",
    name: "Challenge bundle suggestion",
    trigger: "MANUAL",
    stepCount: 1,
    cat: "curriculum",
    description: "Suggest Challenges that work well back to back.",
  },

  // Marketing
  {
    id: "blog_post_notification",
    name: "New blog post notification",
    trigger: "MANUAL",
    stepCount: 1,
    cat: "marketing",
    description: "Notify a segment when a new blog post is published.",
  },
  {
    id: "social_proof_highlight",
    name: "Social proof highlight",
    trigger: "MANUAL",
    stepCount: 1,
    cat: "marketing",
    description: "Share member testimonials or community highlights.",
  },
  {
    id: "seasonal_promotion",
    name: "Seasonal promotion",
    trigger: "MANUAL",
    stepCount: 1,
    cat: "marketing",
    description: "Generic seasonal offer — edit the details before sending.",
  },
  {
    id: "reengagement_90d_inactive",
    name: "Re-engagement — 90 day inactive",
    trigger: "MANUAL",
    stepCount: 1,
    cat: "marketing",
    description: "Win back a member who's gone quiet.",
  },
  {
    id: "anniversary_milestone_1yr",
    name: "Milestone celebration — 1 year",
    trigger: "MANUAL",
    stepCount: 1,
    cat: "marketing",
    description: "Celebrate a member's one-year anniversary.",
  },
  {
    id: "birthday_message",
    name: "Birthday / anniversary message",
    trigger: "MANUAL",
    stepCount: 1,
    cat: "marketing",
    description: "Send a birthday greeting.",
  },

  // Customer success
  {
    id: "feature_spotlight",
    name: "Product feature spotlight",
    trigger: "MANUAL",
    stepCount: 1,
    cat: "success",
    description: "Highlight a feature members tend to miss.",
  },
  {
    id: "support_followup",
    name: "Support follow-up",
    trigger: "MANUAL",
    stepCount: 1,
    cat: "success",
    description: "Follow up after a contact-form or Ask The Fixer submission.",
  },
  {
    id: "nps_survey",
    name: "NPS survey",
    trigger: "MANUAL",
    stepCount: 1,
    cat: "success",
    description: "Ask members how likely they are to recommend Fixer Nation.",
  },
  {
    id: "success_story_spotlight",
    name: "Customer success story spotlight",
    trigger: "MANUAL",
    stepCount: 1,
    cat: "success",
    description: "Share a member's story with the community.",
  },
  {
    id: "pathway_completed",
    name: "Growth Pathway completed",
    trigger: "PATHWAY_COMPLETED",
    stepCount: 1,
    cat: "success",
    description: "Congratulate a member for finishing a Growth Pathway.",
  },
  {
    id: "daily_checkin_streak",
    name: "Daily check-in streak",
    trigger: "DAILY_CHECKIN_STREAK",
    stepCount: 1,
    cat: "success",
    description: "Celebrate a member's daily check-in consistency.",
  },
  {
    id: "recognition_received",
    name: "Recognition received",
    trigger: "RECOGNITION_RECEIVED",
    stepCount: 1,
    cat: "success",
    description: "Notify a member when another member sends them recognition.",
  },
  {
    id: "brain_builder_milestone",
    name: "Brain Builder milestone",
    trigger: "BRAIN_BUILDER_MILESTONE",
    stepCount: 1,
    cat: "success",
    description: "Celebrate a badge earned or streak hit in Brain Builder.",
  },

  // Payments & ops
  {
    id: "payment_failed_alert",
    name: "Payment failed alert",
    trigger: "MANUAL",
    stepCount: 1,
    cat: "payments",
    description: "Alert a member their subscription payment failed.",
  },
  {
    id: "payment_retry_success",
    name: "Payment retry success",
    trigger: "MANUAL",
    stepCount: 1,
    cat: "payments",
    description: "Confirm a subscription payment succeeded on retry.",
  },
  {
    id: "refund_processed_confirmation",
    name: "Refund processed confirmation",
    trigger: "MANUAL",
    stepCount: 1,
    cat: "payments",
    description: "Confirm a refund was issued.",
  },
  {
    id: "invoice_paid_receipt",
    name: "Invoice paid receipt",
    trigger: "MANUAL",
    stepCount: 1,
    cat: "payments",
    description: "Send a receipt after a membership payment succeeds.",
  },
  {
    id: "subscription_paused_notification",
    name: "Subscription paused notification",
    trigger: "MANUAL",
    stepCount: 1,
    cat: "payments",
    description: "Notify a member their membership was paused.",
  },
];

type JourneyRow = {
  id: string;
  name: string;
  trigger: string;
  active: boolean;
  description: string | null;
  createdAt: string;
  _count: { steps: number; enrollments: number };
  activeEnrollments: number;
  completedLast7d: number;
  failedTotal: number;
};

type ActivityGroup = "attention" | "running" | "idle" | "inactive";

function classify(j: JourneyRow): ActivityGroup {
  if (j.failedTotal > 0) return "attention";
  if (!j.active) return "inactive";
  if (j.activeEnrollments > 0 || j.completedLast7d > 0) return "running";
  return "idle";
}

const STATUS_DOT: Record<ActivityGroup, string> = {
  attention: "bg-red-500",
  running: "bg-emerald-500",
  idle: "bg-slate-300",
  inactive: "bg-slate-200 dark:bg-slate-600",
};

function ActivityCell({ journey }: { journey: JourneyRow }) {
  const group = classify(journey);
  return (
    <div className="flex items-center gap-2">
      <span className={`h-2 w-2 shrink-0 rounded-full ${STATUS_DOT[group]}`} />
      {group === "attention" ? (
        <span className="text-red-600 font-semibold dark:text-red-300">
          Needs attention &middot; {journey.failedTotal} failed
        </span>
      ) : group === "running" ? (
        <span className="text-emerald-700 dark:text-emerald-300">
          {journey.activeEnrollments} running
          {journey.completedLast7d > 0 && ` · ${journey.completedLast7d} completed (7d)`}
        </span>
      ) : group === "idle" ? (
        <span className="text-slate-500 dark:text-slate-400">Idle &mdash; no activity</span>
      ) : (
        <span className="text-slate-500 dark:text-slate-400">Inactive</span>
      )}
    </div>
  );
}

interface Props {
  journeys: JourneyRow[];
}

const isQaJourneyName = (name: string) => /qa/i.test(name);

const AutomationsPage: NextPageWithLayout<Props> = ({ journeys: initial }) => {
  const [allJourneys, setJourneys] = useState(initial);
  const [showTest, setShowTest] = useState(false);
  const journeys = showTest ? allJourneys : allJourneys.filter((j) => !isQaJourneyName(j.name));
  const [showNew, setShowNew] = useState(false);
  const [showTemplates, setShowTemplates] = useState(false);
  const [templateCat, setTemplateCat] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [newTrigger, setNewTrigger] = useState("APPLICATION_ACCEPTED");
  const [creating, setCreating] = useState(false);
  const [fromTemplate, setFromTemplate] = useState<string | null>(null);
  const [toggling, setToggling] = useState<Set<string>>(new Set());
  const [showInactive, setShowInactive] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    setCreating(true);
    setCreateError(null);
    try {
      const res = await fetch("/api/admin/automations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: newName.trim(), trigger: newTrigger, active: false }),
      });
      if (res.ok) {
        const journey = await res.json();
        window.location.href = `/admin/automations/${journey.id}`;
        return;
      }
      const data = await res.json().catch(() => null);
      setCreateError(data?.error ?? "Could not create the journey.");
    } catch {
      setCreateError("Network error. Please try again.");
    } finally {
      setCreating(false);
    }
  };

  const handleFromTemplate = async (templateId: string) => {
    setFromTemplate(templateId);
    const res = await fetch("/api/admin/automations/from-template", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ templateId }),
    });
    if (res.ok) {
      const data = await res.json();
      window.location.href = `/admin/automations/${data.id}`;
    }
    setFromTemplate(null);
  };

  const handleToggleActive = async (journey: JourneyRow) => {
    setToggling((prev) => new Set(prev).add(journey.id));
    const res = await fetch(`/api/admin/automations/${journey.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ active: !journey.active }),
    });
    if (res.ok) {
      setJourneys((prev) =>
        prev.map((j) => (j.id === journey.id ? { ...j, active: !j.active } : j))
      );
    }
    setToggling((prev) => {
      const next = new Set(prev);
      next.delete(journey.id);
      return next;
    });
  };

  const activeCount = journeys.filter((j) => j.active).length;
  const totalEnrollments = journeys.reduce((s, j) => s + j.activeEnrollments, 0);
  const totalCompleted7d = journeys.reduce((s, j) => s + j.completedLast7d, 0);
  const attentionJourneys = journeys.filter((j) => j.failedTotal > 0);
  const totalFailed = journeys.reduce((s, j) => s + j.failedTotal, 0);

  const grouped: Record<ActivityGroup, JourneyRow[]> = { attention: [], running: [], idle: [], inactive: [] };
  for (const j of journeys) grouped[classify(j)].push(j);
  const GROUP_ORDER: { key: ActivityGroup; label: string }[] = [
    { key: "attention", label: "Needs attention" },
    { key: "running", label: "Active — running" },
    { key: "idle", label: "Active — idle" },
  ];

  return (
    <div>
      <div className="mb-6 flex items-start justify-between">
        <div>
          <h1 className="text-2xl font-display font-normal text-slate-900 dark:text-slate-100">Automation journeys</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            {journeys.length} journey{journeys.length !== 1 ? "s" : ""} configured
          </p>
        </div>
        <div className="flex items-center gap-2">
          <label className="mr-2 flex items-center gap-2 whitespace-nowrap text-sm text-slate-500 dark:text-slate-400">
            <input
              type="checkbox"
              checked={showTest}
              onChange={(e) => setShowTest(e.target.checked)}
              className="rounded border-slate-300 dark:border-slate-600"
            />
            Show test/QA
          </label>
          <button
            onClick={() => { setShowTemplates(true); setShowNew(false); }}
            className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            From template
          </button>
          <button
            onClick={() => { setShowNew(true); setShowTemplates(false); }}
            className="rounded-lg bg-navy px-4 py-2 text-sm font-semibold text-white hover:bg-navy/90 dark:bg-sky-700 dark:hover:bg-sky-800"
          >
            New journey
          </button>
        </div>
      </div>

      <InsightPanel insights={automationInsights(journeys)} />

      <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-800">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Active journeys</p>
          <p className="mt-1 text-2xl font-bold text-slate-900 dark:text-slate-100">
            {activeCount}
            <span className="text-sm font-normal text-slate-500 dark:text-slate-400"> / {journeys.length}</span>
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-800">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Running now</p>
          <p className="mt-1 text-2xl font-bold text-slate-900 dark:text-slate-100">{totalEnrollments}</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-800">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Completed (7d)</p>
          <p className="mt-1 text-2xl font-bold text-slate-900 dark:text-slate-100">{totalCompleted7d}</p>
        </div>
        <div className={`rounded-xl border p-4 ${attentionJourneys.length > 0 ? "border-red-200 bg-red-50 dark:border-red-900 dark:bg-red-950" : "border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800"}`}>
          <p className={`text-xs font-semibold uppercase tracking-wide ${attentionJourneys.length > 0 ? "text-red-500 dark:text-red-400" : "text-slate-500 dark:text-slate-400"}`}>
            Needs attention
          </p>
          <p className={`mt-1 text-2xl font-bold ${attentionJourneys.length > 0 ? "text-red-700 dark:text-red-400" : "text-slate-900 dark:text-slate-100"}`}>
            {attentionJourneys.length}
          </p>
          {totalFailed > 0 && (
            <p className="mt-0.5 text-xs text-red-500 dark:text-red-300">{totalFailed} failed enrollment{totalFailed !== 1 ? "s" : ""}</p>
          )}
        </div>
      </div>

      {showTemplates && (
        <div className="mb-6 rounded-xl border border-navy/20 bg-white p-5 dark:border-slate-700 dark:bg-slate-800">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-sm font-bold text-slate-800 dark:text-slate-100">Start from a template</h2>
            <button onClick={() => setShowTemplates(false)} className="text-xs text-slate-500 hover:text-slate-600 dark:text-slate-400">Close</button>
          </div>
          <div className="mb-4 flex flex-wrap gap-2">
            <button
              onClick={() => setTemplateCat(null)}
              className={[
                "rounded-full px-3 py-1 text-xs font-semibold transition-colors",
                templateCat === null
                  ? "bg-navy text-white dark:bg-sky-700"
                  : "bg-slate-100 text-slate-500 hover:bg-slate-200 dark:bg-slate-700 dark:text-slate-300 dark:hover:bg-slate-600",
              ].join(" ")}
            >
              All ({JOURNEY_TEMPLATES.length})
            </button>
            {TEMPLATE_CATEGORIES.map((c) => {
              const count = JOURNEY_TEMPLATES.filter((t) => t.cat === c.key).length;
              if (count === 0) return null;
              return (
                <button
                  key={c.key}
                  onClick={() => setTemplateCat(c.key)}
                  className={[
                    "rounded-full px-3 py-1 text-xs font-semibold transition-colors",
                    templateCat === c.key
                      ? "bg-navy text-white dark:bg-sky-700"
                      : "bg-slate-100 text-slate-500 hover:bg-slate-200 dark:bg-slate-700 dark:text-slate-300 dark:hover:bg-slate-600",
                  ].join(" ")}
                >
                  {c.label} ({count})
                </button>
              );
            })}
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {JOURNEY_TEMPLATES.filter((t) => templateCat === null || t.cat === templateCat).map((t) => (
              <button
                key={t.id}
                onClick={() => handleFromTemplate(t.id)}
                disabled={fromTemplate !== null}
                className="rounded-xl border border-slate-200 p-4 text-left hover:border-navy/30 hover:bg-slate-50 transition-colors disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-700"
              >
                <div className="flex items-start justify-between gap-2">
                  <p className="text-sm font-semibold text-navy dark:text-sky-300">{t.name}</p>
                  {fromTemplate === t.id && <span className="shrink-0 text-xs text-slate-500 dark:text-slate-400">Creating…</span>}
                </div>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{t.description}</p>
                <p className="mt-2 text-xs font-semibold text-slate-500 dark:text-slate-400">
                  {TRIGGER_LABELS[t.trigger] ?? t.trigger} · {t.stepCount} steps
                </p>
              </button>
            ))}
          </div>
        </div>
      )}

      {showNew && (
        <div className="mb-6 rounded-xl border border-navy/20 bg-white p-5 dark:border-slate-700 dark:bg-slate-800">
          <h2 className="mb-4 text-sm font-bold text-slate-800 dark:text-slate-100">Create journey</h2>
          {createError && (
            <div className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">{createError}</div>
          )}
          <form onSubmit={handleCreate} className="flex flex-wrap items-end gap-3">
            <div className="flex-1 min-w-[200px]">
              <label className="block text-xs font-semibold text-slate-600 mb-1 dark:text-slate-300">Name *</label>
              <input
                required
                autoFocus
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="e.g. Provider welcome sequence"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy dark:border-slate-700 dark:focus:border-sky-400 dark:focus:ring-sky-400"
              />
            </div>
            <div className="min-w-[200px]">
              <label className="block text-xs font-semibold text-slate-600 mb-1 dark:text-slate-300">Trigger</label>
              <select
                value={newTrigger}
                onChange={(e) => setNewTrigger(e.target.value)}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy dark:border-slate-700 dark:focus:border-sky-400 dark:focus:ring-sky-400"
              >
                {Object.entries(TRIGGER_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>{v}</option>
                ))}
              </select>
            </div>
            <div className="flex gap-2">
              <button
                type="submit"
                disabled={creating || !newName.trim()}
                className="rounded-lg bg-navy px-4 py-2 text-sm font-semibold text-white hover:bg-navy/90 disabled:opacity-40 dark:bg-sky-700 dark:hover:bg-sky-800"
              >
                {creating ? "Creating…" : "Create & edit"}
              </button>
              <button
                type="button"
                onClick={() => { setShowNew(false); setNewName(""); }}
                className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-700"
              >
                Cancel
              </button>
            </div>
          </form>
        </div>
      )}

      {journeys.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white py-16 text-center dark:border-slate-700 dark:bg-slate-800">
          <p className="text-sm font-semibold text-slate-500 dark:text-slate-400">No automation journeys yet.</p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Create a journey to start sending automated email sequences.</p>
        </div>
      ) : (
        <div className="space-y-6">
          {GROUP_ORDER.map(({ key, label }) =>
            grouped[key].length === 0 ? null : (
              <div key={key}>
                <h2 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  {label} <span className="font-normal text-slate-500 dark:text-slate-400">({grouped[key].length})</span>
                </h2>
                <JourneyTable rows={grouped[key]} toggling={toggling} onToggle={handleToggleActive} />
              </div>
            )
          )}

          {grouped.inactive.length > 0 && (
            <div>
              <button
                onClick={() => setShowInactive((v) => !v)}
                className="mb-2 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-500 hover:text-slate-700 dark:text-slate-400"
              >
                <span className={`transition-transform ${showInactive ? "rotate-90" : ""}`}>&rsaquo;</span>
                Inactive <span className="font-normal text-slate-500 dark:text-slate-400">({grouped.inactive.length})</span>
              </button>
              {showInactive && <JourneyTable rows={grouped.inactive} toggling={toggling} onToggle={handleToggleActive} />}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

function JourneyTable({
  rows,
  toggling,
  onToggle,
}: {
  rows: JourneyRow[];
  toggling: Set<string>;
  onToggle: (journey: JourneyRow) => void;
}) {
  return (
    <div className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800">
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="border-b border-slate-100 bg-slate-50 dark:border-slate-700 dark:bg-slate-900">
            <tr>
              <th className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">Journey</th>
              <th className="hidden px-4 py-3 text-left text-xs font-bold uppercase tracking-wide text-slate-500 sm:table-cell dark:text-slate-400">Trigger</th>
              <th className="hidden px-4 py-3 text-left text-xs font-bold uppercase tracking-wide text-slate-500 md:table-cell dark:text-slate-400">Steps</th>
              <th className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">Activity</th>
              <th className="px-4 py-3 text-right text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
            {rows.map((j) => (
              <tr key={j.id} className="hover:bg-slate-50 transition-colors dark:hover:bg-slate-700">
                <td className="px-4 py-3">
                  <Link href={`/admin/automations/${j.id}`} className="font-semibold text-navy hover:underline dark:text-sky-300">
                    {j.name}
                  </Link>
                  {j.description && (
                    <p className="mt-0.5 text-xs text-slate-500 truncate max-w-[280px] dark:text-slate-400">{j.description}</p>
                  )}
                </td>
                <td className="hidden px-4 py-3 text-slate-600 sm:table-cell dark:text-slate-300">
                  {TRIGGER_LABELS[j.trigger] ?? j.trigger}
                </td>
                <td className="hidden px-4 py-3 text-slate-600 md:table-cell dark:text-slate-300">
                  {j._count.steps} step{j._count.steps !== 1 ? "s" : ""}
                </td>
                <td className="px-4 py-3">
                  <ActivityCell journey={j} />
                </td>
                <td className="px-4 py-3 text-right">
                  <button
                    onClick={() => onToggle(j)}
                    disabled={toggling.has(j.id)}
                    className={[
                      "rounded-full px-3 py-1 text-xs font-bold transition-colors disabled:opacity-40",
                      j.active
                        ? "bg-emerald-100 text-emerald-700 hover:bg-emerald-200 dark:bg-emerald-900 dark:text-emerald-300"
                        : "bg-slate-100 text-slate-500 hover:bg-slate-200 dark:bg-slate-700 dark:text-slate-300 dark:hover:bg-slate-600",
                    ].join(" ")}
                  >
                    {toggling.has(j.id) ? "…" : j.active ? "Active" : "Inactive"}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

AutomationsPage.getLayout = (page) => <AdminLayout>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps<Props> = async (context) => {
  const session = await getServerSession(context.req, context.res, authOptions);
  if (!session || !["ADMIN", "SUPER_ADMIN"].includes(session.user.adminRole)) {
    return {
      redirect: {
        destination: `/signin?callbackUrl=${encodeURIComponent(context.resolvedUrl)}`,
        permanent: false,
      },
    };
  }

  const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

  const [journeys, activeEnrollmentCounts, completedCounts, failedCounts] = await Promise.all([
    db.automationJourney.findMany({
      orderBy: { createdAt: "desc" },
      include: { _count: { select: { steps: true, enrollments: true } } },
    }),
    db.automationEnrollment.groupBy({
      by: ["journeyId"],
      where: { status: "ACTIVE" },
      _count: { id: true },
    }),
    db.automationEnrollment.groupBy({
      by: ["journeyId"],
      where: { status: "COMPLETED", completedAt: { gte: sevenDaysAgo } },
      _count: { id: true },
    }),
    db.automationEnrollment.groupBy({
      by: ["journeyId"],
      // All outstanding failures, not just the last 7 days — a failed
      // enrollment doesn't resolve itself, so it stays actionable
      // regardless of when it happened.
      where: { status: "FAILED" },
      _count: { id: true },
    }),
  ]);

  const toMap = (rows: { journeyId: string; _count: { id: number } }[]) => {
    const map: Record<string, number> = {};
    for (const row of rows) map[row.journeyId] = row._count.id;
    return map;
  };
  const activeMap = toMap(activeEnrollmentCounts);
  const completedMap = toMap(completedCounts);
  const failedMap = toMap(failedCounts);

  return {
    props: {
      journeys: journeys.map((j) => ({
        id: j.id,
        name: j.name,
        trigger: j.trigger,
        active: j.active,
        description: j.description,
        createdAt: j.createdAt.toISOString(),
        _count: j._count,
        activeEnrollments: activeMap[j.id] ?? 0,
        completedLast7d: completedMap[j.id] ?? 0,
        failedTotal: failedMap[j.id] ?? 0,
      })),
    },
  };
};

export default AutomationsPage;
