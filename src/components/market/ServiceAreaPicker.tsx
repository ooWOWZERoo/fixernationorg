import { useEffect, useState } from "react";
import { apiRequest } from "@/components/admin/market/ui";
import { FormMessage } from "@/components/dashboard/parts";
import { sellerHelp, sellerInput, sellerLabel, sellerQuietBtn, sellerUrl } from "./seller-ui";

export interface Place {
  id: string;
  name: string;
  scope: string;
}

const SCOPE: Record<string, string> = { ZIP: "ZIP code", CITY: "City", COUNTY: "County", STATE: "State" };

/** The places a service is offered. Each add or remove saves straight away. */
export function ServiceAreaPicker({ sellerId, listingId, places, canEdit, onChanged }: {
  sellerId: string;
  listingId: string;
  places: Place[];
  canEdit: boolean;
  onChanged: () => void;
}) {
  const [q, setQ] = useState("");
  const [found, setFound] = useState<Place[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (q.trim().length < 2) {
      setFound([]);
      return;
    }
    let live = true;
    const t = setTimeout(async () => {
      const res = await apiRequest<{ territories: Place[] }>(sellerUrl("/api/market/seller/territories", sellerId, { q: q.trim() }));
      if (live && res.ok) setFound(res.data.territories.filter((p) => !places.some((x) => x.id === p.id)));
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q, sellerId, places]);

  async function save(ids: string[]) {
    setBusy(true);
    setError(null);
    const res = await apiRequest(sellerUrl("/api/market/seller/listings/" + encodeURIComponent(listingId) + "/territories", sellerId), { method: "PUT", body: { territoryIds: ids } });
    setBusy(false);
    if (res.ok) {
      setQ("");
      onChanged();
    } else setError(res.error);
  }

  return (
    <section aria-labelledby="area-title" className="rounded-2xl border border-navy/10 bg-white p-5 sm:p-6">
      <h2 id="area-title" className="font-display text-xl font-normal text-navy">Where you work</h2>
      <p className={sellerHelp}>Add each place you offer this service. You need at least one before you can send the listing for review.</p>
      {places.length === 0 ? (
        <p className="mt-3 text-sm text-ink">No places added yet.</p>
      ) : (
        <ul className="mt-3 flex flex-wrap gap-2" aria-label="Places you work">
          {places.map((p) => (
            <li key={p.id} className="inline-flex items-center gap-2 rounded-full border border-navy/15 bg-white py-1 pl-3 pr-1 text-sm text-ink">
              <span>{p.name} <span className="text-xs text-ink-soft">({SCOPE[p.scope] ?? p.scope})</span></span>
              {canEdit && (
                <button type="button" disabled={busy} onClick={() => save(places.filter((x) => x.id !== p.id).map((x) => x.id))} aria-label={"Remove " + p.name} className="rounded-full px-2 py-0.5 text-xs font-bold text-navy hover:bg-navy/10 disabled:opacity-60">Remove</button>
              )}
            </li>
          ))}
        </ul>
      )}
      {canEdit && (
        <div className="mt-4">
          <label htmlFor="area-search" className={sellerLabel}>Find a place</label>
          <input id="area-search" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" placeholder="Type a city, county, state or ZIP code" className={sellerInput} />
          {q.trim().length >= 2 && found.length === 0 && <p className={sellerHelp}>Nothing found. Try fewer letters.</p>}
          {found.length > 0 && (
            <ul className="mt-2 divide-y divide-navy/10 rounded-lg border border-navy/10" aria-label="Matching places">
              {found.map((p) => (
                <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm text-ink">
                  <span>{p.name} <span className="text-xs text-ink-soft">({SCOPE[p.scope] ?? p.scope})</span></span>
                  <button type="button" disabled={busy} onClick={() => save([...places.map((x) => x.id), p.id])} className={sellerQuietBtn}>Add</button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {error && <FormMessage ok={false}>{error}</FormMessage>}
    </section>
  );
}
