// The two forms on the seller's Availability page: weekly hours, and one changed day.
import { useState } from "react";
import { apiRequest } from "@/components/admin/market/ui";
import { FormMessage } from "@/components/dashboard/parts";
import { DAY_NAMES, parseTime, timeInput } from "@/lib/market/availability-core";
import { sellerHelp, sellerInput, sellerLabel, sellerPrimaryBtn, sellerQuietBtn, sellerUrl } from "./seller-ui";

const API = "/api/market/seller/availability";
/** Monday first, the way people think about a work week. */
export const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];

/** Both times, or what to fix. */
function readTimes(start: string, end: string): { startMinute: number; endMinute: number } | string {
  const startMinute = parseTime(start);
  const endMinute = parseTime(end, true);
  if (startMinute === null || endMinute === null) return "Enter a start time and an end time.";
  if (startMinute >= endMinute) return "The end has to be later than the start.";
  return { startMinute, endMinute };
}

function Times({ id, zone, start, end, onStart, onEnd }: { id: string; zone: string; start: string; end: string; onStart: (v: string) => void; onEnd: (v: string) => void }) {
  return (
    <>
      <div>
        <label htmlFor={id + "-start"} className={sellerLabel}>From</label>
        <input id={id + "-start"} type="time" value={start} onChange={(e) => onStart(e.target.value)} aria-describedby={id + "-zone"} className={sellerInput} />
      </div>
      <div>
        <label htmlFor={id + "-end"} className={sellerLabel}>To</label>
        <input id={id + "-end"} type="time" value={end} onChange={(e) => onEnd(e.target.value)} aria-describedby={id + "-zone"} className={sellerInput} />
      </div>
      <p id={id + "-zone"} className={`${sellerHelp} sm:col-span-full`}>Times are in {zone}. To stay open until midnight, end at 12:00 AM.</p>
    </>
  );
}

export interface SavedRule {
  id: string;
  weekday: number;
  startMinute: number;
  endMinute: number;
  active: boolean;
}

export function HoursForm({ sellerId, zone, rule, onDone, onCancel }: { sellerId: string; zone: string; rule?: SavedRule; onDone: () => void; onCancel?: () => void }) {
  const id = rule ? "rule-" + rule.id : "rule-new";
  const [weekday, setWeekday] = useState(rule?.weekday ?? 1);
  const [start, setStart] = useState(rule ? timeInput(rule.startMinute) : "09:00");
  const [end, setEnd] = useState(rule ? timeInput(rule.endMinute) : "17:00");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const times = readTimes(start, end);
    if (typeof times === "string") return setError(times);
    setBusy(true);
    const res = await apiRequest(sellerUrl(API + "/rules" + (rule ? "/" + encodeURIComponent(rule.id) : ""), sellerId), { method: rule ? "PATCH" : "POST", body: { weekday, ...times, active: rule?.active ?? true } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    onDone();
  }

  return (
    <form onSubmit={save} noValidate aria-label={rule ? "Edit hours" : "Add hours"}>
      <fieldset disabled={busy} className="grid min-w-0 gap-4 sm:grid-cols-3">
        <legend className="sr-only">Weekly hours</legend>
        <div>
          <label htmlFor={id + "-day"} className={sellerLabel}>Day</label>
          <select id={id + "-day"} value={weekday} onChange={(e) => setWeekday(Number(e.target.value))} className={sellerInput}>
            {WEEK_ORDER.map((d) => <option key={d} value={d}>{DAY_NAMES[d]}</option>)}
          </select>
        </div>
        <Times id={id} zone={zone} start={start} end={end} onStart={setStart} onEnd={setEnd} />
      </fieldset>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button type="submit" disabled={busy} className={sellerPrimaryBtn}>{busy ? "Saving..." : rule ? "Save hours" : "Add hours"}</button>
        {onCancel && <button type="button" onClick={onCancel} className={sellerQuietBtn}>Cancel</button>}
      </div>
      {error && <FormMessage ok={false}>{error}</FormMessage>}
    </form>
  );
}

export function DateForm({ sellerId, zone, today, onDone }: { sellerId: string; zone: string; today: string; onDone: () => void }) {
  const [date, setDate] = useState("");
  const [closed, setClosed] = useState(true);
  const [start, setStart] = useState("09:00");
  const [end, setEnd] = useState("17:00");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (date === "") return setError("Pick a date.");
    const times = closed ? {} : readTimes(start, end);
    if (typeof times === "string") return setError(times);
    setBusy(true);
    const res = await apiRequest(sellerUrl(API + "/exceptions", sellerId), { method: "POST", body: { date, closed, ...times } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setDate("");
    onDone();
  }

  return (
    <form onSubmit={save} noValidate aria-label="Change one day">
      <fieldset disabled={busy} className="grid min-w-0 gap-4 sm:grid-cols-2">
        <legend className="sr-only">One changed day</legend>
        <div className="sm:col-span-2">
          <label htmlFor="date-day" className={sellerLabel}>Date</label>
          <input id="date-day" type="date" min={today} value={date} onChange={(e) => setDate(e.target.value)} className={sellerInput} />
        </div>
        <div role="radiogroup" aria-label="What happens that day" className="flex flex-wrap gap-5 text-sm text-ink sm:col-span-2">
          <label className="inline-flex items-center gap-2"><input type="radio" name="date-kind" checked={closed} onChange={() => setClosed(true)} /> Closed all day</label>
          <label className="inline-flex items-center gap-2"><input type="radio" name="date-kind" checked={!closed} onChange={() => setClosed(false)} /> Open for different hours</label>
        </div>
        {!closed && <Times id="date" zone={zone} start={start} end={end} onStart={setStart} onEnd={setEnd} />}
      </fieldset>
      <div className="mt-4"><button type="submit" disabled={busy} className={sellerPrimaryBtn}>{busy ? "Saving..." : "Save this day"}</button></div>
      {error && <FormMessage ok={false}>{error}</FormMessage>}
    </form>
  );
}
