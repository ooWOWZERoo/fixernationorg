// Tables and labels on the Payouts page that say why money hasn't gone out.
import Link from "next/link";
import { StatusChip } from "@/components/dashboard/parts";
import { ReleaseHold } from "@/components/admin/market/HoldControls";
import { SimulatedBadge, cardCls, fmtDateTime, tdCls, thCls } from "@/components/admin/market/ui";
import { HOLD_TEXT, PAYOUT_WAIT_TEXT, adminOrderPath } from "@/lib/market/order-text";
import type { HeldMoney, WaitReason } from "@/lib/market/payout-views";

const h2Cls = "font-display text-xl font-normal text-slate-900 dark:text-slate-100";
const mutedCls = "text-sm text-slate-500 dark:text-slate-300";
const tableCls = "w-full min-w-[44rem] text-sm";
const linkCls = "font-semibold text-navy underline-offset-2 hover:underline dark:text-sky-200";

/** Whether an order can be paid now, and whether the shop has closed. */
export function PayoutStatus({ wait, closed }: { wait: WaitReason | null; closed: boolean }) {
  const t = wait ? PAYOUT_WAIT_TEXT[wait] : { tone: "ok" as const, text: "Ready" };
  return (
    <span className="flex flex-wrap gap-1">
      <StatusChip tone={t.tone}>{t.text}</StatusChip>
      {closed && wait !== "seller_not_active" && <StatusChip tone="neutral">Closed, final payouts only</StatusChip>}
    </span>
  );
}

/** Holds nobody has released in the time the owner set. Not shown until there is one. */
export function OldHolds({ data, isSuper, reload }: { data: HeldMoney; isSuper: boolean; reload: () => void }) {
  const { old } = data;
  if (!old || old.count === 0) return null;
  return (
    <section className={cardCls} aria-labelledby="old-holds-title" data-testid="old-holds">
      <h2 id="old-holds-title" className={h2Cls}>Holds to look at again ({old.count})</h2>
      <p className={`${mutedCls} mt-1`}>{old.count === 1 ? "This one has" : "These have"} been on hold for more than {old.days === 1 ? "a day" : old.days + " days"}. The seller is still waiting, so release the hold or decide what happens next.</p>
      <HoldTable caption="Payout holds past the review time" holds={old.holds} isSuper={isSuper} reload={reload} />
      {old.count > old.holds.length && <p className={`${mutedCls} mt-2`}>Only the oldest {old.holds.length} are shown.</p>}
    </section>
  );
}

export function HoldTable({ caption, holds, isSuper, reload }: { caption: string; holds: HeldMoney["holds"]; isSuper: boolean; reload: () => void }) {
  return (
    <div className="mt-3 overflow-x-auto">
      <table className={tableCls}>
        <caption className="sr-only">{caption}</caption>
        <thead className="bg-slate-50 dark:bg-slate-900"><tr>
          <th scope="col" className={thCls}>Seller</th><th scope="col" className={thCls}>Reason</th><th scope="col" className={thCls}>Since</th><th scope="col" className={thCls}><span className="sr-only">Actions</span></th>
        </tr></thead>
        <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
          {holds.map((h) => (
            <tr key={h.id}>
              <td className={tdCls}><Link href={adminOrderPath(h.orderId)} className={linkCls}>{h.shop}</Link> {h.simulated && <SimulatedBadge />}</td>
              <td className={tdCls}><StatusChip tone="action">{HOLD_TEXT[h.reason]}</StatusChip>{h.note && <span className="mt-1 block text-slate-600 dark:text-slate-300">{h.note}</span>}</td>
              <td className={`${tdCls} whitespace-nowrap`}>{fmtDateTime(h.placedAt)}</td>
              <td className={tdCls}>{isSuper && <ReleaseHold hold={h} onDone={reload} />}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
