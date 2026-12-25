import Link from "next/link";
import { useRouter } from "next/router";
import { useState } from "react";
import type { GetServerSideProps } from "next";
import { apiRequest } from "@/components/admin/market/ui";
import { FormMessage } from "@/components/dashboard/parts";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { SellerShell, sellerCard, sellerHelp, sellerInput, sellerLabel, sellerPrimaryBtn, sellerQuietBtn, sellerUrl } from "@/components/market/seller-ui";
import { centsToInput, formatDollars, parseDollars, parseWhole } from "@/lib/market/listing-form";
import { loadListingsPage } from "@/lib/market/seller-listing-page";
import { listShippingProfiles } from "@/lib/market/seller-shipping";
import type { NextPageWithLayout } from "@/types/next";

interface Profile {
  id: string;
  name: string;
  flatRateCents: number;
  freeOverCents: number | null;
  handlingDays: number;
  shipFromZip: string;
  listingCount: number;
}
interface Props {
  sellerId: string;
  isTest: boolean;
  canEdit: boolean;
  profiles: Profile[];
}

interface Draft {
  name: string;
  flat: string;
  freeOver: string;
  handling: string;
  zip: string;
}
const blank: Draft = { name: "", flat: "", freeOver: "", handling: "", zip: "" };

function ProfileForm({ sellerId, id, initial, onDone, onCancel }: { sellerId: string; id?: string; initial: Draft; onDone: () => void; onCancel?: () => void }) {
  const [d, setD] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = id ?? "new";
  const set = (patch: Partial<Draft>) => setD((p) => ({ ...p, ...patch }));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const flat = parseDollars(d.flat === "" ? "0" : d.flat);
    const free = d.freeOver.trim() === "" ? null : parseDollars(d.freeOver);
    const handling = parseWhole(d.handling);
    if (d.name.trim() === "") return setError("Enter a name for this profile.");
    if (flat === null) return setError("Enter the shipping price like 6.00. Use 0 for free shipping.");
    if (d.freeOver.trim() !== "" && (free === null || free < 1)) return setError("Enter the order total that ships free, like 75.00, or leave it blank.");
    if (handling === null || Number.isNaN(handling)) return setError("Enter how many days you need to pack and send an order.");
    setBusy(true);
    const url = sellerUrl(id ? "/api/market/seller/shipping/" + encodeURIComponent(id) : "/api/market/seller/shipping", sellerId);
    const res = await apiRequest(url, { method: id ? "PATCH" : "POST", body: { name: d.name.trim(), flatRateCents: flat, freeOverCents: free, handlingDays: handling, shipFromZip: d.zip.trim() } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    if (!id) setD(blank);
    onDone();
  }

  return (
    <form onSubmit={save} noValidate aria-label={id ? "Edit shipping profile" : "New shipping profile"}>
      <fieldset disabled={busy} className="grid min-w-0 gap-4 sm:grid-cols-2">
        <legend className="sr-only">Shipping profile</legend>
        <div className="sm:col-span-2">
          <label htmlFor={key + "-name"} className={sellerLabel}>Name</label>
          <input id={key + "-name"} value={d.name} maxLength={80} onChange={(e) => set({ name: e.target.value })} placeholder="Standard shipping" className={sellerInput} />
        </div>
        <div>
          <label htmlFor={key + "-flat"} className={sellerLabel}>Shipping price (USD)</label>
          <input id={key + "-flat"} inputMode="decimal" value={d.flat} onChange={(e) => set({ flat: e.target.value })} placeholder="6.00" className={sellerInput} />
        </div>
        <div>
          <label htmlFor={key + "-free"} className={sellerLabel}>Free shipping over (USD)</label>
          <input id={key + "-free"} inputMode="decimal" value={d.freeOver} onChange={(e) => set({ freeOver: e.target.value })} placeholder="Leave blank for never" className={sellerInput} />
        </div>
        <div>
          <label htmlFor={key + "-days"} className={sellerLabel}>Days to pack and send</label>
          <input id={key + "-days"} inputMode="numeric" value={d.handling} onChange={(e) => set({ handling: e.target.value })} className={sellerInput} />
        </div>
        <div>
          <label htmlFor={key + "-zip"} className={sellerLabel}>Ship from ZIP code</label>
          <input id={key + "-zip"} inputMode="numeric" value={d.zip} maxLength={5} autoComplete="postal-code" onChange={(e) => set({ zip: e.target.value })} className={sellerInput} />
        </div>
      </fieldset>
      <p className={sellerHelp}>We only ship within the United States for now.</p>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button type="submit" disabled={busy} className={sellerPrimaryBtn}>{busy ? "Saving..." : id ? "Save profile" : "Add profile"}</button>
        {onCancel && <button type="button" onClick={onCancel} className={sellerQuietBtn}>Cancel</button>}
      </div>
      {error && <FormMessage ok={false}>{error}</FormMessage>}
    </form>
  );
}

const ShippingPage: NextPageWithLayout<Props> = ({ isTest, sellerId, canEdit, profiles }) => {
  const router = useRouter();
  const [editing, setEditing] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = async () => { setEditing(null); await router.replace(router.asPath, undefined, { scroll: false }); };

  async function remove(p: Profile) {
    setError(null);
    const res = await apiRequest(sellerUrl("/api/market/seller/shipping/" + encodeURIComponent(p.id), sellerId), { method: "DELETE" });
    setConfirm(null);
    if (res.ok) await refresh();
    else setError(res.error);
  }

  return (
    <SellerShell title="Shipping profiles" tab="Shipping" isTest={isTest}>
      <div className="mx-auto mt-6 max-w-3xl space-y-6">
        <Link href={sellerUrl("/account/seller/listings", sellerId)} className="text-sm font-semibold text-navy underline">Back to your listings</Link>
        <p className="text-sm text-ink-soft">A profile sets what you charge to ship and how fast you send. Pick one on each physical listing.</p>
        {error && <FormMessage ok={false}>{error}</FormMessage>}

        {profiles.length === 0 && (
          <div className={sellerCard} data-testid="shipping-empty">
            <p className="font-bold text-navy">No shipping profiles yet</p>
            <p className="mt-1 text-sm text-ink-soft">{canEdit ? "Make one below, then pick it on your physical listings." : "The owner or a manager can add one."}</p>
          </div>
        )}
        <ul className="space-y-4">
          {profiles.map((p) => (
            <li key={p.id} className={sellerCard}>
              {editing === p.id ? (
                <ProfileForm sellerId={sellerId} id={p.id} onDone={refresh} onCancel={() => setEditing(null)}
                  initial={{ name: p.name, flat: centsToInput(p.flatRateCents), freeOver: centsToInput(p.freeOverCents), handling: String(p.handlingDays), zip: p.shipFromZip }} />
              ) : (
                <>
                  <h2 className="font-bold text-navy">{p.name}</h2>
                  <p className="mt-1 text-sm text-ink">
                    {p.flatRateCents === 0 ? "Free shipping" : formatDollars(p.flatRateCents) + " flat rate"}
                    {p.freeOverCents !== null && p.flatRateCents > 0 ? ", free over " + formatDollars(p.freeOverCents) : ""}. Sent within {p.handlingDays} {p.handlingDays === 1 ? "day" : "days"} from {p.shipFromZip}.
                  </p>
                  <p className="mt-1 text-xs text-ink-soft">{p.listingCount === 0 ? "No listings use it." : p.listingCount === 1 ? "1 listing uses it." : p.listingCount + " listings use it."}</p>
                  {canEdit && (
                    confirm === p.id ? (
                      <div className="mt-3 flex flex-wrap items-center gap-3" role="group" aria-label={"Confirm delete " + p.name}>
                        <span className="text-sm font-semibold text-ink">Delete &quot;{p.name}&quot;?</span>
                        <button type="button" onClick={() => remove(p)} className="rounded-lg bg-red-700 px-4 py-2 text-sm font-bold text-white hover:bg-red-800">Yes, delete it</button>
                        <button type="button" onClick={() => setConfirm(null)} className={sellerQuietBtn}>Keep it</button>
                      </div>
                    ) : (
                      <div className="mt-3 flex flex-wrap gap-2">
                        <button type="button" onClick={() => setEditing(p.id)} className={sellerQuietBtn}>Edit</button>
                        <button type="button" onClick={() => setConfirm(p.id)} className={sellerQuietBtn}>Delete</button>
                      </div>
                    )
                  )}
                </>
              )}
            </li>
          ))}
        </ul>

        {canEdit && (
          <section className={sellerCard} aria-labelledby="new-ship">
            <h2 id="new-ship" className="mb-4 font-display text-xl font-normal text-navy">Add a profile</h2>
            <ProfileForm sellerId={sellerId} initial={blank} onDone={refresh} />
          </section>
        )}
      </div>
    </SellerShell>
  );
};

ShippingPage.getLayout = (page) => <SiteLayout>{page}</SiteLayout>;

export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  const r = await loadListingsPage(ctx);
  if ("stop" in r) return r.stop;
  const rows = await listShippingProfiles(r.seller.id);
  const profiles: Profile[] = rows.map((p) => ({
    id: p.id, name: p.name, flatRateCents: p.flatRateCents, freeOverCents: p.freeOverCents, handlingDays: p.handlingDays, shipFromZip: p.shipFromZip, listingCount: p._count.listings,
  }));
  return { props: { isTest: r.seller.isTest, sellerId: r.seller.id, canEdit: r.canEdit, profiles } };
};

export default ShippingPage;
