import { useState } from "react";
import Link from "next/link";
import { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { MARKET_COMMISSION_SOURCE, isRefundReversal, loadNotPayable } from "@/lib/market/commission";
import type { NextPageWithLayout } from "@/types/next";

// ── types ─────────────────────────────────────────────────────────────────────

type PromoCodeRow = {
  id: string;
  code: string;
  status: string;
  discountType: string;
  discountValue: string;
  maxUses: number | null;
  usedCount: number;
  validFrom: string;
  validUntil: string | null;
  notes: string | null;
  createdAt: string;
};

type CommissionRuleRow = {
  id: string;
  name: string;
  type: string;
  rate: string;
  pendingDays: number;
  appliesTo: string | null;
  active: boolean;
  createdAt: string;
};

type LedgerRow = {
  /** From a Fixer Market sale. Paying it needs a Super Admin and a payment reference. */
  market?: boolean;
  /** Added when a marketplace order was refunded. Nobody can change it by hand. */
  automatic?: boolean;
  id: string;
  status: string;
  sourceType: string;
  description: string | null;
  grossAmount: string;
  commissionAmount: string;
  commissionRate: string | null;
  currency: string;
  pendingUntil: string | null;
  approvedAt: string | null;
  paidAt: string | null;
  notes: string | null;
  createdAt: string;
};

type AffiliateDetail = {
  id: string;
  affiliateType: string;
  status: string;
  attributionWindowDays: number;
  payoutThreshold: string | null;
  payoutCycle: string;
  taxOnboardingDone: boolean;
  payoutOnboardingDone: boolean;
  stripeConnectId: string | null;
  activatedAt: string | null;
  suspendedAt: string | null;
  suspendedReason: string | null;
  revokedAt: string | null;
  notes: string | null;
  assignedBy: string;
  createdAt: string;
  user: { id: string; name: string | null; email: string; role: string };
  application: { id: string; name: string | null; email: string; type: string; status: string } | null;
  promoCodes: PromoCodeRow[];
  commissionRules: CommissionRuleRow[];
  ledgerEntries: LedgerRow[];
};

interface Props {
  affiliate: AffiliateDetail;
  totalOwed: number;
  totalPaid: number;
  isSuper: boolean;
}

// ── constants ─────────────────────────────────────────────────────────────────

const STATUS_BADGE: Record<string, string> = {
  PENDING: "bg-amber/20 text-amber-dark dark:text-amber-200",
  ACTIVE: "bg-green-100 text-green-700 dark:bg-green-900 dark:text-green-400",
  ON_HOLD: "bg-blue-100 text-blue-700 dark:bg-blue-900 dark:text-blue-300",
  SUSPENDED: "bg-orange-100 text-orange-700 dark:bg-orange-900 dark:text-orange-300",
  REVOKED: "bg-slate-100 text-slate-500 dark:bg-slate-700 dark:text-slate-300",
  CLOSED: "bg-slate-100 text-slate-500 dark:text-slate-300 dark:bg-slate-700",
};

const LEDGER_BADGE: Record<string, string> = {
  PENDING: "bg-amber/20 text-amber-dark dark:text-amber-200",
  APPROVED: "bg-blue-100 text-blue-700 dark:bg-blue-900 dark:text-blue-300",
  PAID: "bg-green-100 text-green-700 dark:bg-green-900 dark:text-green-400",
  REVERSED: "bg-red-100 text-red-600 dark:bg-red-900 dark:text-red-300",
  ON_HOLD: "bg-slate-100 text-slate-500 dark:bg-slate-700 dark:text-slate-300",
  CANCELLED: "bg-slate-100 text-slate-500 dark:text-slate-300 dark:bg-slate-700",
};

const PROMO_BADGE: Record<string, string> = {
  ACTIVE: "bg-green-100 text-green-700 dark:bg-green-900 dark:text-green-400",
  INACTIVE: "bg-slate-100 text-slate-500 dark:bg-slate-700 dark:text-slate-300",
  EXPIRED: "bg-slate-100 text-slate-500 dark:text-slate-300 dark:bg-slate-700",
};

// ── helpers ───────────────────────────────────────────────────────────────────

function fmt(amount: string | null | undefined, currency = "USD") {
  if (!amount) return "—";
  return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(
    parseFloat(amount)
  );
}

function pct(rate: string | null | undefined) {
  if (!rate) return "—";
  return `${(parseFloat(rate) * 100).toFixed(2)}%`;
}

// ── component ─────────────────────────────────────────────────────────────────

const AffiliateDetailPage: NextPageWithLayout<Props> = ({ affiliate: initial, totalOwed, totalPaid, isSuper }) => {
  const [affiliate, setAffiliate] = useState(initial);
  const [activeTab, setActiveTab] = useState<"promo" | "rules" | "ledger" | "settings">("promo");

  // Status action state
  const [newStatus, setNewStatus] = useState("");
  const [statusReason, setStatusReason] = useState("");
  const [changingStatus, setChangingStatus] = useState(false);

  // Promo code form
  const [promoForm, setPromoForm] = useState({
    discountType: "PERCENTAGE",
    discountValue: "",
    maxUses: "",
    validUntil: "",
    notes: "",
    customCode: "",
  });
  const [addingPromo, setAddingPromo] = useState(false);
  const [promoResult, setPromoResult] = useState<{ ok: boolean; message: string } | null>(null);

  // Commission rule form
  const [ruleForm, setRuleForm] = useState({
    name: "",
    type: "PERCENTAGE",
    rate: "",
    pendingDays: "30",
    appliesTo: "",
  });
  const [addingRule, setAddingRule] = useState(false);

  // Ledger entry form
  const [ledgerForm, setLedgerForm] = useState({
    sourceType: "MANUAL",
    description: "",
    grossAmount: "",
    commissionAmount: "",
    commissionRate: "",
    pendingDays: "0",
    notes: "",
  });
  const [addingLedger, setAddingLedger] = useState(false);
  const [ledgerResult, setLedgerResult] = useState<{ ok: boolean; message: string } | null>(null);

  // Ledger entry status transitions
  const [transitioningEntry, setTransitioningEntry] = useState<Set<string>>(new Set());
  const [reverseTarget, setReverseTarget] = useState<string | null>(null);
  const [reverseReason, setReverseReason] = useState("");
  const [payTarget, setPayTarget] = useState<string | null>(null);
  const [payReference, setPayReference] = useState("");

  // Settings form
  const [settings, setSettings] = useState({
    attributionWindowDays: String(affiliate.attributionWindowDays),
    payoutThreshold: affiliate.payoutThreshold ?? "",
    payoutCycle: affiliate.payoutCycle,
    taxOnboardingDone: affiliate.taxOnboardingDone,
    payoutOnboardingDone: affiliate.payoutOnboardingDone,
    stripeConnectId: affiliate.stripeConnectId ?? "",
    notes: affiliate.notes ?? "",
  });
  const [savingSettings, setSavingSettings] = useState(false);

  const patch = async (body: object) => {
    const res = await fetch(`/api/admin/affiliates/${affiliate.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return { ok: res.ok, data: await res.json() };
  };

  const handleStatusChange = async () => {
    if (!newStatus) return;
    setChangingStatus(true);
    const { ok, data } = await patch({ action: "status", status: newStatus, reason: statusReason.trim() || undefined });
    if (ok) {
      setAffiliate((prev) => ({ ...prev, ...data }));
      setNewStatus("");
      setStatusReason("");
    }
    setChangingStatus(false);
  };

  const handleAddPromo = async (e: React.FormEvent) => {
    e.preventDefault();
    setAddingPromo(true);
    setPromoResult(null);
    const { ok, data } = await patch({
      action: "promo",
      discountType: promoForm.discountType,
      discountValue: parseFloat(promoForm.discountValue),
      maxUses: promoForm.maxUses ? parseInt(promoForm.maxUses) : undefined,
      validUntil: promoForm.validUntil || undefined,
      notes: promoForm.notes.trim() || undefined,
      customCode: promoForm.customCode.trim() || undefined,
    });
    if (ok) {
      setAffiliate((prev) => ({ ...prev, promoCodes: [data, ...prev.promoCodes] }));
      setPromoForm({ discountType: "PERCENTAGE", discountValue: "", maxUses: "", validUntil: "", notes: "", customCode: "" });
      setPromoResult({ ok: true, message: `Code ${data.code} created.` });
      setTimeout(() => setPromoResult(null), 4000);
    } else {
      setPromoResult({ ok: false, message: data.error ?? "Failed to create code." });
    }
    setAddingPromo(false);
  };

  const handleAddRule = async (e: React.FormEvent) => {
    e.preventDefault();
    setAddingRule(true);
    const { ok, data } = await patch({
      action: "rule",
      name: ruleForm.name.trim(),
      type: ruleForm.type,
      rate: parseFloat(ruleForm.rate) / (ruleForm.type === "PERCENTAGE" ? 100 : 1),
      pendingDays: parseInt(ruleForm.pendingDays),
      appliesTo: ruleForm.appliesTo.trim() || undefined,
    });
    if (ok) {
      setAffiliate((prev) => ({ ...prev, commissionRules: [...prev.commissionRules, data] }));
      setRuleForm({ name: "", type: "PERCENTAGE", rate: "", pendingDays: "30", appliesTo: "" });
    }
    setAddingRule(false);
  };

  const handleDeactivateRule = async (ruleId: string) => {
    const { ok, data } = await patch({ action: "deactivate_rule", ruleId });
    if (ok) {
      setAffiliate((prev) => ({
        ...prev,
        commissionRules: prev.commissionRules.map((r) => (r.id === ruleId ? { ...r, active: false } : r)),
      }));
    }
    void data;
  };

  const handleAddLedger = async (e: React.FormEvent) => {
    e.preventDefault();
    setAddingLedger(true);
    setLedgerResult(null);
    const { ok, data } = await patch({
      action: "ledger",
      sourceType: ledgerForm.sourceType,
      description: ledgerForm.description.trim(),
      grossAmount: parseFloat(ledgerForm.grossAmount),
      commissionAmount: parseFloat(ledgerForm.commissionAmount),
      commissionRate: ledgerForm.commissionRate ? parseFloat(ledgerForm.commissionRate) / 100 : undefined,
      pendingDays: parseInt(ledgerForm.pendingDays),
      notes: ledgerForm.notes.trim() || undefined,
    });
    if (ok) {
      setAffiliate((prev) => ({ ...prev, ledgerEntries: [data, ...prev.ledgerEntries] }));
      setLedgerForm({ sourceType: "MANUAL", description: "", grossAmount: "", commissionAmount: "", commissionRate: "", pendingDays: "0", notes: "" });
      setLedgerResult({ ok: true, message: "Entry added." });
      setTimeout(() => setLedgerResult(null), 3000);
    } else {
      setLedgerResult({ ok: false, message: data.error ?? "Failed." });
    }
    setAddingLedger(false);
  };

  const handleLedgerTransition = async (
    entryId: string,
    action: "approve" | "hold" | "release" | "pay" | "reverse",
    extra?: Record<string, string>
  ) => {
    setLedgerResult(null);
    setTransitioningEntry((prev) => new Set(prev).add(entryId));
    try {
      const res = await fetch(`/api/admin/commissions/${entryId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...extra }),
      });
      if (res.ok) {
        const updated = await res.json();
        setAffiliate((prev) => ({
          ...prev,
          ledgerEntries: prev.ledgerEntries.map((e) =>
            e.id === entryId ? { ...e, status: updated.status } : e
          ),
        }));
        if (action === "pay") {
          setPayTarget(null);
          setPayReference("");
        }
      } else {
        const failed = await res.json().catch(() => ({}));
        setLedgerResult({ ok: false, message: failed.error ?? "That didn't work. Reload and try again." });
        // A blocked marketplace commission comes back already reversed.
        if (failed.status === "REVERSED") {
          setAffiliate((prev) => ({ ...prev, ledgerEntries: prev.ledgerEntries.map((e) => (e.id === entryId ? { ...e, status: "REVERSED" } : e)) }));
        }
      }
    } finally {
      setTransitioningEntry((prev) => {
        const next = new Set(prev);
        next.delete(entryId);
        return next;
      });
      if (action === "reverse") {
        setReverseTarget(null);
        setReverseReason("");
      }
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    const { ok, data } = await patch({
      action: "settings",
      attributionWindowDays: parseInt(settings.attributionWindowDays),
      payoutThreshold: settings.payoutThreshold ? parseFloat(settings.payoutThreshold) : undefined,
      payoutCycle: settings.payoutCycle,
      taxOnboardingDone: settings.taxOnboardingDone,
      payoutOnboardingDone: settings.payoutOnboardingDone,
      stripeConnectId: settings.stripeConnectId.trim() || undefined,
      notes: settings.notes.trim() || undefined,
    });
    if (ok) setAffiliate((prev) => ({ ...prev, ...data }));
    setSavingSettings(false);
  };

  const displayName = affiliate.user.name ?? affiliate.user.email;

  return (
    <div>
      {/* Breadcrumb */}
      <div className="mb-5 flex items-center gap-2 text-sm text-slate-500 dark:text-slate-400">
        <Link href="/admin/affiliates" className="hover:text-navy transition-colors dark:hover:text-sky-300">Affiliates</Link>
        <span>/</span>
        <span className="font-medium text-slate-800 truncate max-w-sm dark:text-slate-100">{displayName}</span>
      </div>

      {/* Header */}
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-display font-normal text-slate-900 dark:text-slate-100">{displayName}</h1>
            <span className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide ${affiliate.affiliateType === "AMBASSADOR" ? "bg-purple-100 text-purple-700 dark:bg-purple-900 dark:text-purple-300" : "bg-navy/10 text-navy dark:text-sky-300"}`}>
              {affiliate.affiliateType}
            </span>
            <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${STATUS_BADGE[affiliate.status] ?? "bg-slate-100 text-slate-500 dark:bg-slate-700 dark:text-slate-300"}`}>
              {affiliate.status}
            </span>
          </div>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{affiliate.user.email}</p>
        </div>
        {affiliate.application && (
          <Link
            href={`/admin/applications/${affiliate.application.id}`}
            className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 transition-colors dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            View application →
          </Link>
        )}
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        {/* ── Left: tabs ──────────────────────────────────────────────────── */}
        <div className="space-y-4 lg:col-span-2">
          {/* Tab bar */}
          <div className="flex border-b border-slate-200 dark:border-slate-700">
            {(["promo", "rules", "ledger", "settings"] as const).map((t) => (
              <button
                key={t}
                onClick={() => setActiveTab(t)}
                className={`px-4 py-2.5 text-sm font-semibold capitalize transition-colors ${activeTab === t ? "border-b-2 border-navy text-navy dark:text-sky-300" : "text-slate-500 hover:text-slate-800 dark:text-slate-400"}`}
              >
                {t === "promo" ? "Promo codes" : t === "rules" ? "Commission rules" : t === "ledger" ? "Ledger" : "Settings"}
                {t === "promo" && affiliate.promoCodes.length > 0 && (
                  <span className="ml-1.5 rounded-full bg-slate-100 px-1.5 py-0.5 text-xs text-slate-500 dark:bg-slate-700 dark:text-slate-300">{affiliate.promoCodes.length}</span>
                )}
              </button>
            ))}
          </div>

          {/* ── Promo codes tab ────────────────────────────────────────────── */}
          {activeTab === "promo" && (
            <div className="space-y-4">
              {/* Add promo form */}
              <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-700 dark:bg-slate-800">
                <h3 className="mb-4 text-sm font-bold text-slate-800 dark:text-slate-100">Add promo code</h3>
                {promoResult && (
                  <div className={`mb-3 rounded-lg px-3 py-2 text-sm font-medium ${promoResult.ok ? "bg-green-50 text-green-700 dark:bg-green-950 dark:text-green-400" : "bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-400"}`}>
                    {promoResult.message}
                  </div>
                )}
                <form onSubmit={handleAddPromo} className="space-y-3">
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 mb-1 dark:text-slate-300">Discount type</label>
                      <select value={promoForm.discountType} onChange={(e) => setPromoForm((f) => ({ ...f, discountType: e.target.value }))} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy dark:border-slate-700 dark:focus:border-sky-400 dark:focus:ring-sky-400">
                        <option value="PERCENTAGE">Percentage</option>
                        <option value="FLAT">Flat amount</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 mb-1 dark:text-slate-300">
                        {promoForm.discountType === "PERCENTAGE" ? "Discount %" : "Discount $"} *
                      </label>
                      <input required type="number" min="0.01" step="0.01" value={promoForm.discountValue} onChange={(e) => setPromoForm((f) => ({ ...f, discountValue: e.target.value }))} placeholder={promoForm.discountType === "PERCENTAGE" ? "10" : "25.00"} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy dark:border-slate-700 dark:focus:border-sky-400 dark:focus:ring-sky-400" />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 mb-1 dark:text-slate-300">Max uses</label>
                      <input type="number" min="1" value={promoForm.maxUses} onChange={(e) => setPromoForm((f) => ({ ...f, maxUses: e.target.value }))} placeholder="Unlimited" className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy dark:border-slate-700 dark:focus:border-sky-400 dark:focus:ring-sky-400" />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 mb-1 dark:text-slate-300">Custom code</label>
                      <input value={promoForm.customCode} onChange={(e) => setPromoForm((f) => ({ ...f, customCode: e.target.value }))} placeholder="Auto-generated if blank" className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy uppercase dark:border-slate-700 dark:focus:border-sky-400 dark:focus:ring-sky-400" />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 mb-1 dark:text-slate-300">Expires</label>
                      <input type="date" value={promoForm.validUntil} onChange={(e) => setPromoForm((f) => ({ ...f, validUntil: e.target.value }))} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy dark:border-slate-700 dark:focus:border-sky-400 dark:focus:ring-sky-400" />
                    </div>
                  </div>
                  <button type="submit" disabled={addingPromo || !promoForm.discountValue} className="rounded-lg bg-navy px-4 py-2 text-sm font-semibold text-white hover:bg-navy/90 disabled:opacity-40 dark:bg-sky-700 dark:hover:bg-sky-800">
                    {addingPromo ? "Creating…" : "Create code"}
                  </button>
                </form>
              </div>

              {/* Promo code list */}
              {affiliate.promoCodes.length === 0 ? (
                <p className="text-sm text-slate-500 px-1 dark:text-slate-400">No promo codes yet.</p>
              ) : (
                <div className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800">
                  <table className="w-full text-sm">
                    <thead className="border-b border-slate-100 bg-slate-50 dark:border-slate-700 dark:bg-slate-900">
                      <tr>
                        <th className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">Code</th>
                        <th className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">Discount</th>
                        <th className="hidden px-4 py-3 text-left text-xs font-bold uppercase tracking-wide text-slate-500 sm:table-cell dark:text-slate-400">Uses</th>
                        <th className="hidden px-4 py-3 text-left text-xs font-bold uppercase tracking-wide text-slate-500 md:table-cell dark:text-slate-400">Expires</th>
                        <th className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
                      {affiliate.promoCodes.map((p) => (
                        <tr key={p.id}>
                          <td className="px-4 py-3 font-mono font-semibold text-slate-900 dark:text-slate-100">{p.code}</td>
                          <td className="px-4 py-3 text-slate-700 dark:text-slate-200">
                            {p.discountType === "PERCENTAGE"
                              ? `${parseFloat(p.discountValue)}%`
                              : fmt(p.discountValue)}
                          </td>
                          <td className="hidden px-4 py-3 text-slate-600 sm:table-cell dark:text-slate-300">
                            {p.usedCount}{p.maxUses ? ` / ${p.maxUses}` : ""}
                          </td>
                          <td className="hidden px-4 py-3 text-slate-600 md:table-cell dark:text-slate-300">
                            {p.validUntil ? new Date(p.validUntil).toLocaleDateString() : "—"}
                          </td>
                          <td className="px-4 py-3">
                            <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-semibold ${PROMO_BADGE[p.status] ?? "bg-slate-100 text-slate-500 dark:bg-slate-700 dark:text-slate-300"}`}>
                              {p.status}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* ── Commission rules tab ────────────────────────────────────────── */}
          {activeTab === "rules" && (
            <div className="space-y-4">
              <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-700 dark:bg-slate-800">
                <h3 className="mb-4 text-sm font-bold text-slate-800 dark:text-slate-100">Add commission rule</h3>
                <form onSubmit={handleAddRule} className="space-y-3">
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                    <div className="sm:col-span-2">
                      <label className="block text-xs font-semibold text-slate-600 mb-1 dark:text-slate-300">Rule name *</label>
                      <input required value={ruleForm.name} onChange={(e) => setRuleForm((f) => ({ ...f, name: e.target.value }))} placeholder="e.g. Standard referral 10%" className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy dark:border-slate-700 dark:focus:border-sky-400 dark:focus:ring-sky-400" />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 mb-1 dark:text-slate-300">Type</label>
                      <select value={ruleForm.type} onChange={(e) => setRuleForm((f) => ({ ...f, type: e.target.value }))} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy dark:border-slate-700 dark:focus:border-sky-400 dark:focus:ring-sky-400">
                        <option value="PERCENTAGE">Percentage</option>
                        <option value="FLAT" disabled={ruleForm.appliesTo === "MARKET"}>Flat $</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 mb-1 dark:text-slate-300">
                        Rate {ruleForm.type === "PERCENTAGE" ? "(%)" : "($)"} *
                      </label>
                      <input required type="number" min="0.01" step="0.01" value={ruleForm.rate} onChange={(e) => setRuleForm((f) => ({ ...f, rate: e.target.value }))} placeholder={ruleForm.type === "PERCENTAGE" ? "10" : "25.00"} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy dark:border-slate-700 dark:focus:border-sky-400 dark:focus:ring-sky-400" />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 mb-1 dark:text-slate-300">Pending days</label>
                      <input type="number" min="0" value={ruleForm.pendingDays} onChange={(e) => setRuleForm((f) => ({ ...f, pendingDays: e.target.value }))} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy dark:border-slate-700 dark:focus:border-sky-400 dark:focus:ring-sky-400" />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 mb-1 dark:text-slate-300">Applies to</label>
                      {/* Fixed set, not free text -- appliesTo is matched by exact string
                          equality in pickRule() (src/lib/commission.ts), so a typo here
                          (e.g. "Book" vs "BOOK") would silently produce $0 commission with
                          no error. MEMBERSHIP, BOOK and MARKET are wired to an actual
                          attribution path. MARKET is explicit only and never matched
                          by the catch-all, and it has to be a percentage; DIGITAL/PHYSICAL exist as ProductType
                          values but nothing computes them for commission purposes yet. */}
                      <select value={ruleForm.appliesTo} onChange={(e) => setRuleForm((f) => ({ ...f, appliesTo: e.target.value, ...(e.target.value === "MARKET" ? { type: "PERCENTAGE" } : {}) }))} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy dark:border-slate-700 dark:focus:border-sky-400 dark:focus:ring-sky-400">
                        <option value="">All products except Book and Marketplace (catch-all)</option>
                        <option value="MEMBERSHIP">Membership</option>
                        <option value="BOOK">Book</option>
                        <option value="MARKET">Marketplace</option>
                      </select>
                      {ruleForm.appliesTo === "MARKET" && (
                        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                          Marketplace rules are always a percentage of the list price, and never pay more than our fee on the item. Sellers don&apos;t earn on their own items.
                        </p>
                      )}
                    </div>
                  </div>
                  <button type="submit" disabled={addingRule || !ruleForm.name || !ruleForm.rate} className="rounded-lg bg-navy px-4 py-2 text-sm font-semibold text-white hover:bg-navy/90 disabled:opacity-40 dark:bg-sky-700 dark:hover:bg-sky-800">
                    {addingRule ? "Adding…" : "Add rule"}
                  </button>
                </form>
              </div>

              {affiliate.commissionRules.length === 0 ? (
                <p className="text-sm text-slate-500 px-1 dark:text-slate-400">No commission rules yet.</p>
              ) : (
                <div className="space-y-2">
                  {affiliate.commissionRules.map((r) => (
                    <div key={r.id} className={`flex items-start justify-between gap-3 rounded-xl border px-4 py-3 ${r.active ? "border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800" : "border-slate-100 bg-slate-50 dark:border-slate-700 dark:bg-slate-900"}`}>
                      <div>
                        <p className={`font-semibold text-sm ${r.active ? "text-slate-900 dark:text-slate-100" : "text-slate-500 line-through dark:text-slate-400"}`}>{r.name}</p>
                        <p className="text-xs text-slate-500 mt-0.5 dark:text-slate-400">
                          {r.type === "PERCENTAGE" ? pct(r.rate) : fmt(r.rate)} &middot; {r.pendingDays}d pending
                          {r.appliesTo ? ` · ${r.appliesTo}` : " · all products except Book and Marketplace"}
                        </p>
                      </div>
                      {r.active && (
                        <button onClick={() => handleDeactivateRule(r.id)} className="shrink-0 rounded px-2 py-1 text-xs font-semibold text-slate-500 hover:text-red-600 hover:bg-red-50 dark:text-slate-400 dark:hover:text-red-300 dark:hover:bg-red-950">
                          Deactivate
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* ── Ledger tab ─────────────────────────────────────────────────── */}
          {activeTab === "ledger" && (
            <div className="space-y-4">
              <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-700 dark:bg-slate-800">
                <h3 className="mb-4 text-sm font-bold text-slate-800 dark:text-slate-100">Add manual entry</h3>
                {ledgerResult && (
                  <div className={`mb-3 rounded-lg px-3 py-2 text-sm font-medium ${ledgerResult.ok ? "bg-green-50 text-green-700 dark:bg-green-950 dark:text-green-400" : "bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-400"}`}>
                    {ledgerResult.message}
                  </div>
                )}
                <form onSubmit={handleAddLedger} className="space-y-3">
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 mb-1 dark:text-slate-300">Type</label>
                      <select value={ledgerForm.sourceType} onChange={(e) => setLedgerForm((f) => ({ ...f, sourceType: e.target.value }))} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy dark:border-slate-700 dark:focus:border-sky-400 dark:focus:ring-sky-400">
                        <option value="MANUAL">Manual adjustment</option>
                        <option value="BONUS">Bonus</option>
                        <option value="REVERSAL">Reversal</option>
                      </select>
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-xs font-semibold text-slate-600 mb-1 dark:text-slate-300">Description *</label>
                      <input required value={ledgerForm.description} onChange={(e) => setLedgerForm((f) => ({ ...f, description: e.target.value }))} placeholder="e.g. Q3 performance bonus" className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy dark:border-slate-700 dark:focus:border-sky-400 dark:focus:ring-sky-400" />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 mb-1 dark:text-slate-300">Transaction $ *</label>
                      <input required type="number" step="0.01" value={ledgerForm.grossAmount} onChange={(e) => setLedgerForm((f) => ({ ...f, grossAmount: e.target.value }))} placeholder="0.00" className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy dark:border-slate-700 dark:focus:border-sky-400 dark:focus:ring-sky-400" />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 mb-1 dark:text-slate-300">Commission $ *</label>
                      <input required type="number" step="0.01" value={ledgerForm.commissionAmount} onChange={(e) => setLedgerForm((f) => ({ ...f, commissionAmount: e.target.value }))} placeholder="0.00" className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy dark:border-slate-700 dark:focus:border-sky-400 dark:focus:ring-sky-400" />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 mb-1 dark:text-slate-300">Pending days</label>
                      <input type="number" min="0" value={ledgerForm.pendingDays} onChange={(e) => setLedgerForm((f) => ({ ...f, pendingDays: e.target.value }))} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy dark:border-slate-700 dark:focus:border-sky-400 dark:focus:ring-sky-400" />
                    </div>
                  </div>
                  <button type="submit" disabled={addingLedger || !ledgerForm.description || !ledgerForm.grossAmount || !ledgerForm.commissionAmount} className="rounded-lg bg-navy px-4 py-2 text-sm font-semibold text-white hover:bg-navy/90 disabled:opacity-40 dark:bg-sky-700 dark:hover:bg-sky-800">
                    {addingLedger ? "Adding…" : "Add entry"}
                  </button>
                </form>
              </div>

              {affiliate.ledgerEntries.length === 0 ? (
                <p className="text-sm text-slate-500 px-1 dark:text-slate-400">No ledger entries yet. Entries are created automatically when referrals convert or manually above.</p>
              ) : (
                <div className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800">
                  <table className="w-full text-sm">
                    <thead className="border-b border-slate-100 bg-slate-50 dark:border-slate-700 dark:bg-slate-900">
                      <tr>
                        <th className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">Description</th>
                        <th className="hidden px-4 py-3 text-right text-xs font-bold uppercase tracking-wide text-slate-500 sm:table-cell dark:text-slate-400">Transaction</th>
                        <th className="px-4 py-3 text-right text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">Commission</th>
                        <th className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">Status</th>
                        <th className="px-4 py-3 text-right text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
                      {affiliate.ledgerEntries.map((l) => (
                        <>
                          <tr key={l.id} className="hover:bg-slate-50 transition-colors dark:hover:bg-slate-700">
                            <td className="px-4 py-3">
                              <p className="font-medium text-slate-900 dark:text-slate-100">{l.description ?? l.sourceType}</p>
                              <p className="text-xs text-slate-500 dark:text-slate-400">
                                {l.sourceType} &middot; {new Date(l.createdAt).toLocaleDateString()}
                              </p>
                            </td>
                            <td className="hidden px-4 py-3 text-right text-slate-600 sm:table-cell dark:text-slate-300">{fmt(l.grossAmount)}</td>
                            <td className="px-4 py-3 text-right font-semibold text-slate-900 dark:text-slate-100">{fmt(l.commissionAmount)}</td>
                            <td className="px-4 py-3">
                              <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-semibold ${LEDGER_BADGE[l.status] ?? "bg-slate-100 text-slate-500 dark:bg-slate-700 dark:text-slate-300"}`}>
                                {l.status}
                              </span>
                            </td>
                            <td className="px-4 py-3 text-right">
                              {(l.status === "PENDING" || l.status === "ON_HOLD") && !l.automatic && (
                                <div className="flex items-center justify-end gap-1.5">
                                  {l.status === "PENDING" && (
                                    <button
                                      onClick={() => handleLedgerTransition(l.id, "approve")}
                                      disabled={transitioningEntry.has(l.id)}
                                      className="rounded px-2 py-1 text-xs font-semibold text-blue-700 hover:bg-blue-50 disabled:opacity-40 dark:text-blue-300"
                                    >
                                      Approve
                                    </button>
                                  )}
                                  {l.status === "ON_HOLD" && (
                                    <button
                                      onClick={() => handleLedgerTransition(l.id, "release")}
                                      disabled={transitioningEntry.has(l.id)}
                                      className="rounded px-2 py-1 text-xs font-semibold text-slate-600 hover:bg-slate-100 disabled:opacity-40 dark:text-slate-300 dark:hover:bg-slate-700"
                                    >
                                      Release
                                    </button>
                                  )}
                                  {l.status === "PENDING" && (
                                    <button
                                      onClick={() => handleLedgerTransition(l.id, "hold")}
                                      disabled={transitioningEntry.has(l.id)}
                                      className="rounded px-2 py-1 text-xs font-semibold text-slate-500 hover:bg-slate-100 disabled:opacity-40 dark:text-slate-400 dark:hover:bg-slate-700"
                                    >
                                      Hold
                                    </button>
                                  )}
                                  <button
                                    onClick={() => setReverseTarget(reverseTarget === l.id ? null : l.id)}
                                    disabled={transitioningEntry.has(l.id)}
                                    className="rounded px-2 py-1 text-xs font-semibold text-red-400 hover:bg-red-50 disabled:opacity-40 dark:hover:bg-red-950"
                                  >
                                    Reverse
                                  </button>
                                </div>
                              )}
                              {l.automatic && <span className="text-xs text-slate-500 dark:text-slate-400">Added automatically after a refund</span>}
                              {l.status === "APPROVED" && !l.automatic && (
                                <div className="flex items-center justify-end gap-1.5">
                                  <button
                                    onClick={() => {
                                      if (!l.market) return void handleLedgerTransition(l.id, "pay");
                                      setPayReference("");
                                      setPayTarget(payTarget === l.id ? null : l.id);
                                    }}
                                    disabled={transitioningEntry.has(l.id) || (l.market && !isSuper)}
                                    title={l.market && !isSuper ? "Only a Super Admin can mark marketplace commission as paid" : undefined}
                                    className="rounded px-2 py-1 text-xs font-semibold text-green-700 hover:bg-green-50 disabled:opacity-40 dark:text-green-400"
                                  >
                                    {transitioningEntry.has(l.id) ? "…" : "Mark paid"}
                                  </button>
                                  <button
                                    onClick={() => handleLedgerTransition(l.id, "hold")}
                                    disabled={transitioningEntry.has(l.id)}
                                    className="rounded px-2 py-1 text-xs font-semibold text-slate-500 hover:bg-slate-100 disabled:opacity-40 dark:text-slate-400 dark:hover:bg-slate-700"
                                  >
                                    Hold
                                  </button>
                                  <button
                                    onClick={() => setReverseTarget(reverseTarget === l.id ? null : l.id)}
                                    disabled={transitioningEntry.has(l.id)}
                                    className="rounded px-2 py-1 text-xs font-semibold text-red-400 hover:bg-red-50 disabled:opacity-40 dark:hover:bg-red-950"
                                  >
                                    Reverse
                                  </button>
                                </div>
                              )}
                            </td>
                          </tr>
                          {payTarget === l.id && (
                            <tr key={`${l.id}-pay`}>
                              <td colSpan={5} className="bg-green-50 px-4 py-3 dark:bg-green-950">
                                <form
                                  className="flex flex-wrap items-center gap-2"
                                  onSubmit={(e) => { e.preventDefault(); void handleLedgerTransition(l.id, "pay", { reference: payReference.trim() }); }}
                                >
                                  <label htmlFor={`pay-${l.id}`} className="text-xs font-semibold text-slate-700 dark:text-slate-200">Payment reference</label>
                                  <input
                                    id={`pay-${l.id}`}
                                    required
                                    maxLength={200}
                                    value={payReference}
                                    onChange={(e) => setPayReference(e.target.value)}
                                    placeholder="Check number or transfer id"
                                    className="min-w-[12rem] flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-sm focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy dark:border-slate-600 dark:focus:border-sky-400 dark:focus:ring-sky-400"
                                  />
                                  <button
                                    type="submit"
                                    disabled={!payReference.trim() || transitioningEntry.has(l.id)}
                                    className="rounded-lg bg-green-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-green-800 disabled:opacity-40"
                                  >
                                    Mark {fmt(l.commissionAmount)} as paid
                                  </button>
                                  <button type="button" onClick={() => setPayTarget(null)} className="text-xs font-semibold text-slate-600 hover:text-slate-800 dark:text-slate-300">Cancel</button>
                                  <p className="w-full text-xs text-slate-600 dark:text-slate-300">Pay the affiliate first. This records the payment but doesn&apos;t send any money.</p>
                                  {affiliate.ledgerEntries.some((x) => x.automatic && x.status === "APPROVED") && (
                                    <p className="w-full text-xs font-semibold text-slate-700 dark:text-slate-200">A refund still has to come off this affiliate&apos;s pay, and it won&apos;t come off this one. To take it off now, use Pay all on the <Link href="/admin/commissions" className="underline">Commissions page</Link>.</p>
                                  )}
                                </form>
                              </td>
                            </tr>
                          )}
                          {reverseTarget === l.id && (
                            <tr key={`${l.id}-reverse`}>
                              <td colSpan={5} className="bg-red-50 px-4 py-3 dark:bg-red-950">
                                <div className="flex items-center gap-2">
                                  <input
                                    value={reverseReason}
                                    onChange={(e) => setReverseReason(e.target.value)}
                                    placeholder="Reason for reversal (required)"
                                    className="flex-1 rounded-lg border border-red-200 px-3 py-1.5 text-sm focus:border-red-400 focus:outline-none focus:ring-1 focus:ring-red-300 dark:border-red-900"
                                  />
                                  <button
                                    onClick={() => handleLedgerTransition(l.id, "reverse", { reason: reverseReason })}
                                    disabled={!reverseReason.trim() || transitioningEntry.has(l.id)}
                                    className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-40"
                                  >
                                    Confirm reverse
                                  </button>
                                  <button
                                    onClick={() => { setReverseTarget(null); setReverseReason(""); }}
                                    className="text-xs font-semibold text-slate-500 hover:text-slate-700 dark:text-slate-400"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              </td>
                            </tr>
                          )}
                        </>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* ── Settings tab ───────────────────────────────────────────────── */}
          {activeTab === "settings" && (
            <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-700 dark:bg-slate-800">
              <h3 className="mb-4 text-sm font-bold text-slate-800 dark:text-slate-100">Affiliate settings</h3>
              <form onSubmit={handleSaveSettings} className="space-y-4">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label className="block text-xs font-semibold text-slate-600 mb-1 dark:text-slate-300">Attribution window (days)</label>
                    <input type="number" min="1" value={settings.attributionWindowDays} onChange={(e) => setSettings((s) => ({ ...s, attributionWindowDays: e.target.value }))} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy dark:border-slate-700 dark:focus:border-sky-400 dark:focus:ring-sky-400" />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-600 mb-1 dark:text-slate-300">Payout cycle</label>
                    <select value={settings.payoutCycle} onChange={(e) => setSettings((s) => ({ ...s, payoutCycle: e.target.value }))} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy dark:border-slate-700 dark:focus:border-sky-400 dark:focus:ring-sky-400">
                      <option value="MONTHLY">Monthly</option>
                      <option value="BIWEEKLY">Biweekly</option>
                      <option value="WEEKLY">Weekly</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-600 mb-1 dark:text-slate-300">Payout threshold ($)</label>
                    <input type="number" min="0" step="0.01" value={settings.payoutThreshold} onChange={(e) => setSettings((s) => ({ ...s, payoutThreshold: e.target.value }))} placeholder="e.g. 50.00" className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy dark:border-slate-700 dark:focus:border-sky-400 dark:focus:ring-sky-400" />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-600 mb-1 dark:text-slate-300">Stripe Connect ID</label>
                    <input value={settings.stripeConnectId} onChange={(e) => setSettings((s) => ({ ...s, stripeConnectId: e.target.value }))} placeholder="acct_..." className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy font-mono dark:border-slate-700 dark:focus:border-sky-400 dark:focus:ring-sky-400" />
                  </div>
                </div>

                <div className="flex flex-wrap gap-4 pt-1">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input type="checkbox" checked={settings.taxOnboardingDone} onChange={(e) => setSettings((s) => ({ ...s, taxOnboardingDone: e.target.checked }))} className="h-4 w-4 rounded border-slate-300 text-navy focus:ring-navy dark:border-slate-600 dark:text-sky-300 dark:focus:ring-sky-400" />
                    <span className="text-sm text-slate-700 dark:text-slate-200">Tax onboarding complete (W-9/W-8)</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input type="checkbox" checked={settings.payoutOnboardingDone} onChange={(e) => setSettings((s) => ({ ...s, payoutOnboardingDone: e.target.checked }))} className="h-4 w-4 rounded border-slate-300 text-navy focus:ring-navy dark:border-slate-600 dark:text-sky-300 dark:focus:ring-sky-400" />
                    <span className="text-sm text-slate-700 dark:text-slate-200">Payout onboarding complete</span>
                  </label>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1 dark:text-slate-300">Internal notes</label>
                  <textarea value={settings.notes} onChange={(e) => setSettings((s) => ({ ...s, notes: e.target.value }))} rows={3} className="w-full resize-none rounded-lg border border-slate-200 px-3 py-2.5 text-sm focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy dark:border-slate-700 dark:focus:border-sky-400 dark:focus:ring-sky-400" />
                </div>

                <button type="submit" disabled={savingSettings} className="rounded-lg bg-navy px-5 py-2.5 text-sm font-semibold text-white hover:bg-navy/90 disabled:opacity-40 dark:bg-sky-700 dark:hover:bg-sky-800">
                  {savingSettings ? "Saving…" : "Save settings"}
                </button>
              </form>
            </div>
          )}
        </div>

        {/* ── Right: status + overview ─────────────────────────────────────── */}
        <div className="space-y-4">
          {/* Status management */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3 dark:border-slate-700 dark:bg-slate-800">
            <p className="text-sm font-bold text-slate-800 dark:text-slate-100">Status</p>
            <div className="flex flex-wrap gap-2">
              {(["PENDING", "ACTIVE", "ON_HOLD", "SUSPENDED", "REVOKED", "CLOSED"] as const).map((s) => (
                <button
                  key={s}
                  onClick={() => setNewStatus(newStatus === s ? "" : s)}
                  disabled={affiliate.status === s}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-30 ${newStatus === s ? "border-navy bg-navy text-white dark:bg-sky-700" : "border-slate-200 text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-700"}`}
                >
                  {s.replace("_", " ")}
                </button>
              ))}
            </div>
            {newStatus && (
              <div className="space-y-2 pt-1">
                {(newStatus === "SUSPENDED" || newStatus === "REVOKED") && (
                  <input
                    value={statusReason}
                    onChange={(e) => setStatusReason(e.target.value)}
                    placeholder="Reason (optional)"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy dark:border-slate-700 dark:focus:border-sky-400 dark:focus:ring-sky-400"
                  />
                )}
                <button
                  onClick={handleStatusChange}
                  disabled={changingStatus}
                  className="w-full rounded-lg bg-navy px-4 py-2 text-sm font-semibold text-white hover:bg-navy/90 disabled:opacity-40 dark:bg-sky-700 dark:hover:bg-sky-800"
                >
                  {changingStatus ? "Updating…" : `Set to ${newStatus.replace("_", " ")}`}
                </button>
              </div>
            )}
          </div>

          {/* Onboarding checklist */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3 dark:border-slate-700 dark:bg-slate-800">
            <p className="text-sm font-bold text-slate-800 dark:text-slate-100">Onboarding status</p>
            <div className="space-y-2 text-sm">
              {[
                { label: "Application accepted", done: true },
                { label: "Affiliate provisioned", done: true },
                { label: "Commission rule set", done: affiliate.commissionRules.some((r) => r.active) },
                { label: "Promo code created", done: affiliate.promoCodes.length > 0 },
                { label: "Tax onboarding (W-9)", done: affiliate.taxOnboardingDone },
                { label: "Payout onboarding", done: affiliate.payoutOnboardingDone },
                { label: "Activated", done: affiliate.status === "ACTIVE" },
              ].map(({ label, done }) => (
                <div key={label} className="flex items-center gap-2.5">
                  <span className={`h-4 w-4 rounded-full flex items-center justify-center shrink-0 ${done ? "bg-green-500" : "bg-slate-200 dark:bg-slate-600"}`}>
                    {done && (
                      <svg className="h-2.5 w-2.5 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                      </svg>
                    )}
                  </span>
                  <span className={done ? "text-slate-700 dark:text-slate-200" : "text-slate-500 dark:text-slate-400"}>{label}</span>
                </div>
              ))}
            </div>
          </div>

          {/* Running balance */}
          <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-800">
            <p className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">Balance</p>
            <div className="flex items-center justify-between">
              <span className="text-sm text-slate-500 dark:text-slate-400">Owed</span>
              <span className="text-lg font-bold text-amber-700 dark:text-amber-300">{fmt(String(totalOwed))}</span>
            </div>
            <div className="mt-1.5 flex items-center justify-between">
              <span className="text-sm text-slate-500 dark:text-slate-400">Paid out</span>
              <span className="text-sm font-semibold text-slate-600 dark:text-slate-300">{fmt(String(totalPaid))}</span>
            </div>
            <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">Owed = APPROVED entries awaiting payout. Mark an entry Paid on the Ledger tab to move it here.</p>
          </div>

          {/* Metadata */}
          <div className="rounded-xl border border-slate-100 bg-slate-50 p-4 text-xs text-slate-500 space-y-1 dark:text-slate-400 dark:border-slate-700 dark:bg-slate-900">
            <div className="flex justify-between"><span>Attribution window</span><span>{affiliate.attributionWindowDays}d</span></div>
            <div className="flex justify-between"><span>Payout cycle</span><span>{affiliate.payoutCycle}</span></div>
            {affiliate.payoutThreshold && <div className="flex justify-between"><span>Payout threshold</span><span>{fmt(affiliate.payoutThreshold)}</span></div>}
            <div className="flex justify-between"><span>Assigned by</span><span className="truncate max-w-[130px]">{affiliate.assignedBy}</span></div>
            <div className="flex justify-between"><span>Created</span><span>{new Date(affiliate.createdAt).toLocaleDateString()}</span></div>
            {affiliate.activatedAt && <div className="flex justify-between"><span>Activated</span><span>{new Date(affiliate.activatedAt).toLocaleDateString()}</span></div>}
          </div>
        </div>
      </div>
    </div>
  );
};

AffiliateDetailPage.getLayout = (page) => <AdminLayout>{page}</AdminLayout>;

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

  const { id } = context.params as { id: string };

  const affiliate = await db.affiliateAssignment.findUnique({
    where: { id },
    include: {
      user: { select: { id: true, name: true, email: true, role: true } },
      application: { select: { id: true, name: true, email: true, type: true, status: true } },
      promoCodes: { orderBy: { createdAt: "desc" } },
      commissionRules: { orderBy: { createdAt: "asc" } },
      ledgerEntries: { orderBy: { createdAt: "desc" }, take: 50 },
    },
  });

  if (!affiliate) return { notFound: true };

  // Computed from the full ledger, not the capped 50-row `ledgerEntries`
  // included above -- an affiliate with more history than that would
  // otherwise get a silently wrong lifetime total.
  // Simulated and test sellers' sales aren't owed to anyone. The payout queue leaves them out too.
  const notPayable = await loadNotPayable(db, id);
  const [owedAgg, paidAgg] = await Promise.all([
    db.commissionLedger.aggregate({ where: { affiliateId: id, status: "APPROVED", id: { notIn: [...notPayable.keys()] } }, _sum: { commissionAmount: true } }),
    db.commissionLedger.aggregate({ where: { affiliateId: id, status: "PAID" }, _sum: { commissionAmount: true } }),
  ]);

  const ledgerEntries = affiliate.ledgerEntries.map((e) => ({ ...e, market: e.sourceType === MARKET_COMMISSION_SOURCE, automatic: isRefundReversal(e) }));

  return {
    props: {
      isSuper: session.user.adminRole === "SUPER_ADMIN",
      affiliate: JSON.parse(JSON.stringify({ ...affiliate, ledgerEntries })),
      totalOwed: parseFloat(String(owedAgg._sum.commissionAmount ?? 0)),
      totalPaid: parseFloat(String(paidAgg._sum.commissionAmount ?? 0)),
    },
  };
};

export default AffiliateDetailPage;
