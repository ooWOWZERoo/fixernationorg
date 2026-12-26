import { useState } from "react";
import { apiRequest } from "@/components/admin/market/ui";
import { RULE_LABELS, RULE_LIMITS, WEEKDAYS, type RuleName, type RuleState } from "@/lib/market/rules-core";

const FIELDS: Record<RuleName, { unit: string; help: string }> = {
  autoDeliveryDays: { unit: "days after shipping", help: "If the buyer hasn't said it arrived by then, we count the order as delivered." },
  payoutDelayDays: { unit: "days after delivery", help: "How long a seller waits before an order can be paid out. If the commercial terms on an order set their own payout delay, that one is used." },
  payoutCadence: { unit: "every week", help: "Payouts go out once a week, on this day (UTC)." },
  newSellerDelayDays: { unit: "days after delivery", help: "Sellers on the New tier wait this long if it's more than the usual wait. It replaces the usual wait and isn't added to it." },
  newSellerPeriodDays: { unit: "days after activation", help: "After this, a seller on the New tier gets the usual payout wait." },
  reservationMinutes: { unit: "minutes", help: "How long stock is held while a buyer pays. Stripe won't allow less than 30 minutes." },
  balanceDueDays: { unit: "days after the job", help: "How long a buyer has to pay the rest once a service is done." },
  serviceReleaseDays: { unit: "days after the balance is paid", help: "How long a seller waits to be paid for a service." },
  cancelFreeHours: { unit: "hours before the start", help: "Buyers can cancel a booking for free until this point. A listing can set its own cutoff." },
  bookingOverdueDays: { unit: "days after the start", help: "If the seller still hasn't said how a booking went by then, admins get a notice. It doesn't change the booking or any payment." },
  bookingReminderHours: { unit: "hours before the start", help: "The buyer and the seller's owner and managers each get one reminder about this long before a booking starts." },
  holdReviewDays: { unit: "days on hold", help: "Payout holds older than this get their own list on the Payouts page, so none is forgotten. It doesn't release anything. While it's empty there's no list." },
};

const DAY_NAMES: Record<(typeof WEEKDAYS)[number], string> = { MON: "Monday", TUE: "Tuesday", WED: "Wednesday", THU: "Thursday", FRI: "Friday", SAT: "Saturday", SUN: "Sunday" };

const inputCls = "rounded-lg border-navy/15 text-sm disabled:opacity-60 dark:border-slate-600";

export function RulesForm({ initial, canEdit }: { initial: RuleState[]; canEdit: boolean }) {
  const [rules, setRules] = useState(initial);
  const [drafts, setDrafts] = useState<Partial<Record<RuleName, string>>>({});
  const [saving, setSaving] = useState<RuleName | null>(null);
  const [message, setMessage] = useState<{ name: RuleName; ok: boolean; text: string } | null>(null);

  async function save(name: RuleName, value: string) {
    setSaving(name);
    setMessage(null);
    const res = await apiRequest<{ rules: RuleState[] }>("/api/admin/market/rules", { method: "POST", body: { name, value } });
    setSaving(null);
    if (!res.ok) return setMessage({ name, ok: false, text: res.error });
    setRules(res.data.rules);
    setDrafts((d) => ({ ...d, [name]: undefined }));
    setMessage({ name, ok: true, text: "Saved." });
  }

  return (
    <section aria-labelledby="rules-title" className="mt-6 rounded-xl border border-navy/10 bg-white p-5 dark:border-slate-700 dark:bg-slate-800 sm:p-6">
      <h2 id="rules-title" className="font-display text-2xl font-normal text-navy dark:text-white">Rules</h2>
      <p className="mt-2 max-w-3xl text-sm text-ink-soft dark:text-slate-300">
        Waiting times for orders, payouts and bookings. Each one starts to count when that part of the marketplace is built.
        {!canEdit && " Only a Super Admin can change them."}
      </p>
      <ul className="mt-4 divide-y divide-navy/10 dark:divide-slate-700">
        {rules.map((rule) => {
          const { name } = rule;
          const value = drafts[name] ?? rule.value ?? "";
          const id = "rule-" + name;
          const note = message?.name === name ? message : rule.problem ? { ok: false, text: rule.problem } : null;
          const set = (v: string) => setDrafts((d) => ({ ...d, [name]: v }));
          return (
            <li key={name} className="py-4">
              <form
                noValidate
                onSubmit={(e) => {
                  e.preventDefault();
                  save(name, value.trim());
                }}
              >
                <label htmlFor={id} className="block text-sm font-semibold text-navy dark:text-white">{RULE_LABELS[name]}</label>
                <p id={id + "-help"} className="text-xs text-ink-soft dark:text-slate-300">{FIELDS[name].help}</p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  {name === "payoutCadence" ? (
                    <select id={id} aria-describedby={id + "-help"} value={value} disabled={!canEdit || saving !== null} onChange={(e) => set(e.target.value)} className={inputCls + " w-40"}>
                      {rule.problem && <option value={rule.value ?? ""}>Choose a day</option>}
                      {WEEKDAYS.map((d) => <option key={d} value={"weekly:" + d}>{DAY_NAMES[d]}</option>)}
                    </select>
                  ) : (
                    <input
                      id={id} type="number" inputMode="numeric" step={1} min={RULE_LIMITS[name].min} max={RULE_LIMITS[name].max}
                      aria-describedby={id + "-help"} value={value} disabled={!canEdit || saving !== null}
                      onChange={(e) => set(e.target.value)} className={inputCls + " w-24 tabular-nums"}
                    />
                  )}
                  <span className="text-sm text-ink-soft dark:text-slate-300">{FIELDS[name].unit}</span>
                  {canEdit && value !== (rule.value ?? "") && (
                    <button type="submit" aria-label={"Save " + RULE_LABELS[name]} disabled={saving !== null} className="rounded-lg border border-navy/15 px-3 py-1.5 text-xs font-bold text-navy hover:bg-cream-panel disabled:opacity-60 dark:border-slate-600 dark:text-sky-200 dark:hover:bg-slate-700">
                      {saving === name ? "Saving..." : "Save"}
                    </button>
                  )}
                </div>
                <p role="status" className={`text-sm ${note ? "mt-2" : ""} ${note?.ok ? "text-forest dark:text-green-300" : "text-red-700 dark:text-red-300"}`}>{note?.text}</p>
              </form>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
