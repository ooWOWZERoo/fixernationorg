import Link from "next/link";
import { useRouter } from "next/router";
import { useId, useMemo, useState } from "react";
import { apiRequest } from "@/components/admin/market/ui";
import { FormMessage } from "@/components/dashboard/parts";
import { buildListingPayload, cancelHelp, depositHint, emptyDraft, emptyReturns, emptyService, type DraftType, type FormDraft, type VariantDraft } from "@/lib/market/listing-form";
import {
  ALLOWED_MEDIA_HOSTS, MAX_LISTING_TITLE, MAX_MEDIA_PER_LISTING, MAX_VARIANTS_PER_LISTING, changedMaterialFields, statusAfterEdit,
  type ListingContent, type ListingStatusName, type MaterialField,
} from "@/lib/market/listing-rules";
import { RETURN_LIMITS } from "@/lib/market/return-terms";
import { POLICY_CATEGORIES, POLICY_NAME, POLICY_URL } from "@/lib/market/prohibited-policy";
import { sellerCard, sellerHelp, sellerInput, sellerLabel, sellerPrimaryBtn, sellerQuietBtn, sellerUrl } from "./seller-ui";

export interface Option {
  id: string;
  name: string;
}

const TYPE_LABEL: Record<DraftType, string> = { GOODS_PHYSICAL: "A physical item you ship", GOODS_DIGITAL: "A digital item", SERVICE: "A service you do for someone" };
const MATERIAL_WORDS: Record<MaterialField, string> = {
  title: "the title", price: "a price", description: "the description", media: "the pictures", type: "the type", category: "the category",
};

function contentOf(p: Record<string, unknown>): ListingContent {
  const variants = p.variants as { id?: string; priceCents: number | null }[];
  return {
    type: p.type as ListingContent["type"], title: p.title as string, description: p.description as string, categoryId: p.categoryId as string,
    priceCents: p.priceCents as number, variants: variants.map((v) => ({ id: v.id ?? null, priceCents: v.priceCents })), media: p.media as ListingContent["media"],
  };
}

const list = (words: string[]) => (words.length < 2 ? words.join("") : words.slice(0, -1).join(", ") + " and " + words[words.length - 1]);

/** The short version of the prohibited items policy. Closed until the seller opens it. */
export function CantSellHere() {
  return (
    <details className={sellerCard} data-testid="cant-sell">
      <summary className="cursor-pointer font-bold text-navy">What you can&apos;t sell here</summary>
      <p className="mt-3 text-sm text-ink">
        This is the short version of our <Link href={POLICY_URL} className="font-semibold text-navy underline">{POLICY_NAME}</Link>. A person reads every listing before it goes live. If you&apos;re not sure about something, <Link href="/contact" className="font-semibold text-navy underline">ask us first</Link>.
      </p>
      <dl className="mt-4 space-y-3 text-sm">
        {POLICY_CATEGORIES.map((c) => (
          <div key={c.id}>
            <dt className="font-semibold text-navy">{c.title}</dt>
            <dd className="text-ink">{c.summary}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

/** One form for a new listing and for editing a saved one. */
export function ListingForm({ sellerId, listingId, status, initial, categories, shipping, cancelDefault, canEdit, onPreviewSite, onSaved }: {
  sellerId: string;
  /** Absent for a new listing. */
  listingId?: string;
  status?: ListingStatusName;
  initial?: FormDraft;
  categories: Option[];
  shipping: Option[];
  /** Our cutoff for a service that doesn't set one. Null while we haven't set it. */
  cancelDefault: number | null;
  canEdit: boolean;
  onPreviewSite: boolean;
  onSaved?: (result: { toStatus: string; material: string[] }) => void;
}) {
  const router = useRouter();
  const uid = useId();
  const start = useMemo(() => initial ?? emptyDraft(), [initial]);
  const [d, setD] = useState<FormDraft>(start);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const id = (name: string) => uid + "-" + name;
  const set = <K extends keyof FormDraft>(k: K, v: FormDraft[K]) => { setD((p) => ({ ...p, [k]: v })); setSaved(null); };

  const physical = d.type === "GOODS_PHYSICAL";
  const service = d.type === "SERVICE";
  const depositWarning = service ? depositHint(d.price, d.service.depositPercent) : null;
  const editable = canEdit && status !== "PENDING_REVIEW";

  // What this save would do to the listing's review status, shown before they press Save.
  const effect = useMemo(() => {
    if (!listingId || !status) return null;
    const before = buildListingPayload(start);
    const after = buildListingPayload(d);
    if (!before.ok || !after.ok) return null;
    const material = changedMaterialFields(contentOf(before.payload), contentOf(after.payload));
    return { material, to: statusAfterEdit(status, material, null) };
  }, [d, start, listingId, status]);

  function pickType(type: DraftType) {
    setD((p) => {
      let variants = p.variants.map((v) => (type === "GOODS_PHYSICAL" ? v : { ...v, stock: "" }));
      if (type !== "SERVICE" && variants.length === 0) variants = emptyDraft(type).variants;
      return { ...p, type, variants, service: type === "SERVICE" ? p.service : emptyService(), returns: type === "SERVICE" ? emptyReturns() : p.returns };
    });
    setSaved(null);
  }
  const setVariant = (i: number, patch: Partial<VariantDraft>) => { setD((p) => ({ ...p, variants: p.variants.map((v, j) => (j === i ? { ...v, ...patch } : v)) })); setSaved(null); };
  const setService = (patch: Partial<FormDraft["service"]>) => { setD((p) => ({ ...p, service: { ...p.service, ...patch } })); setSaved(null); };
  const setReturns = (patch: Partial<FormDraft["returns"]>) => { setD((p) => ({ ...p, returns: { ...p.returns, ...patch } })); setSaved(null); };
  const setMedia = (i: number, patch: Partial<FormDraft["media"][number]>) => { setD((p) => ({ ...p, media: p.media.map((m, j) => (j === i ? { ...m, ...patch } : m)) })); setSaved(null); };

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSaved(null);
    const built = buildListingPayload(d);
    if (!built.ok) return setError(built.error);
    setBusy(true);
    const url = listingId ? sellerUrl("/api/market/seller/listings/" + encodeURIComponent(listingId), sellerId) : sellerUrl("/api/market/seller/listings", sellerId);
    const res = await apiRequest<{ listing: { id: string; status: string }; material?: string[] }>(url, { method: listingId ? "PATCH" : "POST", body: built.payload });
    if (!res.ok) {
      setBusy(false);
      return setError(res.error);
    }
    if (!listingId) {
      await router.push(sellerUrl("/account/seller/listings/" + encodeURIComponent(res.data.listing.id), sellerId, { created: "1" }));
      return;
    }
    setSaved("Saved.");
    setBusy(false);
    onSaved?.({ toStatus: res.data.listing.status, material: res.data.material ?? [] });
  }

  const warn = effect && effect.to !== null && effect.to !== status && effect.material.length > 0
    ? effect.to === "PENDING_REVIEW"
      ? "You changed " + list(effect.material.map((m) => MATERIAL_WORDS[m])) + ". Saving takes this listing off the shop until we review it again."
      : "You changed " + list(effect.material.map((m) => MATERIAL_WORDS[m])) + ". Saving moves this listing back to a draft, and you'll need to send it for review again."
    : null;
  const saveLabel = busy ? "Saving..." : !listingId ? "Save draft" : warn ? "Save and ask for a new review" : "Save changes";

  return (
    <form onSubmit={save} className="space-y-6" aria-label={listingId ? "Edit listing" : "New listing"} noValidate>
      <CantSellHere />
      <fieldset disabled={!editable || busy} className={`${sellerCard} min-w-0 space-y-5`}>
        <legend className="sr-only">The basics</legend>
        <h2 className="font-display text-xl font-normal text-navy">The basics</h2>
        <div>
          <label htmlFor={id("type")} className={sellerLabel}>What are you selling?</label>
          <select id={id("type")} value={d.type} onChange={(e) => pickType(e.target.value as DraftType)} className={sellerInput}>
            {(Object.keys(TYPE_LABEL) as DraftType[]).map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor={id("title")} className={sellerLabel}>Title</label>
          <input id={id("title")} value={d.title} maxLength={MAX_LISTING_TITLE} onChange={(e) => set("title", e.target.value)} className={sellerInput} aria-describedby={id("title-help")} />
          <p id={id("title-help")} className={sellerHelp}>{d.title.length} of {MAX_LISTING_TITLE} characters.</p>
        </div>
        <div>
          <label htmlFor={id("desc")} className={sellerLabel}>Description</label>
          <textarea id={id("desc")} value={d.description} rows={6} maxLength={20000} onChange={(e) => set("description", e.target.value)} className={sellerInput} />
          <p className={sellerHelp}>Say what it is and what&apos;s included, and mention anything a buyer should know first.</p>
        </div>
        <div className="grid gap-5 sm:grid-cols-2">
          <div>
            <label htmlFor={id("cat")} className={sellerLabel}>Category</label>
            <select id={id("cat")} value={d.categoryId} onChange={(e) => set("categoryId", e.target.value)} className={sellerInput}>
              <option value="">Pick one</option>
              {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor={id("price")} className={sellerLabel}>{service ? "Price of the service" : "Price"} (USD)</label>
            <input id={id("price")} inputMode="decimal" value={d.price} onChange={(e) => set("price", e.target.value)} placeholder="12.50" className={sellerInput} aria-describedby={id("price-help")} />
            <p id={id("price-help")} className={sellerHelp}>From $1.00 to $10,000.00. An option can set its own price below.</p>
          </div>
        </div>
      </fieldset>

      <fieldset disabled={!editable || busy} className={`${sellerCard} min-w-0 space-y-4`}>
        <legend className="sr-only">Options</legend>
        <h2 className="font-display text-xl font-normal text-navy">{service ? "Options (optional)" : "Options and stock"}</h2>
        <p className={sellerHelp}>
          {service ? "Use options if you offer more than one version, like a standard visit and a full day." : physical ? "Use one option for a single item, or add sizes and colors. Leave stock blank if you never run out." : "Use one option for a single item, or add versions."}
        </p>
        {d.variants.length === 0 && <p className="text-sm text-ink">No options. The service uses the price above.</p>}
        <ul className="space-y-4">
          {d.variants.map((v, i) => (
            <li key={v.id ?? "new-" + i} className="rounded-xl border border-navy/10 p-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor={id("v-label-" + i)} className={sellerLabel}>Option name</label>
                  <input id={id("v-label-" + i)} value={v.label} maxLength={120} onChange={(e) => setVariant(i, { label: e.target.value })} className={sellerInput} />
                </div>
                <div>
                  <label htmlFor={id("v-sku-" + i)} className={sellerLabel}>SKU (optional)</label>
                  <input id={id("v-sku-" + i)} value={v.sku} maxLength={64} onChange={(e) => setVariant(i, { sku: e.target.value })} className={sellerInput} />
                </div>
                <div>
                  <label htmlFor={id("v-price-" + i)} className={sellerLabel}>Price for this option (optional)</label>
                  <input id={id("v-price-" + i)} inputMode="decimal" value={v.price} onChange={(e) => setVariant(i, { price: e.target.value })} placeholder="Uses the listing price" className={sellerInput} />
                </div>
                {physical && (
                  <div>
                    <label htmlFor={id("v-stock-" + i)} className={sellerLabel}>Stock</label>
                    <input id={id("v-stock-" + i)} inputMode="numeric" value={v.stock} onChange={(e) => setVariant(i, { stock: e.target.value })} placeholder="No limit" className={sellerInput} aria-describedby={v.reserved ? id("v-res-" + i) : undefined} />
                    {!!v.reserved && <p id={id("v-res-" + i)} className={sellerHelp}>{v.reserved} reserved for orders. Stock can't go below that.</p>}
                  </div>
                )}
              </div>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                <label className="flex items-center gap-2 text-sm text-ink">
                  <input type="checkbox" checked={v.active} onChange={(e) => setVariant(i, { active: e.target.checked })} className="h-4 w-4" />
                  Available to buy
                </label>
                <button type="button" onClick={() => { setD((p) => ({ ...p, variants: p.variants.filter((_, j) => j !== i) })); setSaved(null); }} disabled={!service && d.variants.length === 1} className={sellerQuietBtn}>
                  Remove option
                </button>
              </div>
            </li>
          ))}
        </ul>
        <button type="button" disabled={d.variants.length >= MAX_VARIANTS_PER_LISTING} onClick={() => { setD((p) => ({ ...p, variants: [...p.variants, { label: "", sku: "", price: "", stock: "", active: true }] })); setSaved(null); }} className={sellerQuietBtn}>Add an option</button>
        {d.variants.length >= MAX_VARIANTS_PER_LISTING && <p className={sellerHelp}>That's the most options one listing can have ({MAX_VARIANTS_PER_LISTING}).</p>}
      </fieldset>

      {physical && (
        <fieldset disabled={!editable || busy} className={`${sellerCard} min-w-0 space-y-5`}>
          <legend className="sr-only">Shipping</legend>
          <h2 className="font-display text-xl font-normal text-navy">Shipping</h2>
          <div className="grid gap-5 sm:grid-cols-2">
            <div>
              <label htmlFor={id("ship")} className={sellerLabel}>Shipping profile</label>
              <select id={id("ship")} value={d.shippingProfileId} onChange={(e) => set("shippingProfileId", e.target.value)} className={sellerInput}>
                <option value="">None yet</option>
                {shipping.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
              <p className={sellerHelp}>Physical items need one before you can send the listing for review. {shipping.length === 0 ? "You haven't made one yet. " : ""}<Link href={sellerUrl("/account/seller/shipping", sellerId)} className="font-semibold text-navy underline">Manage shipping profiles</Link></p>
            </div>
            <div>
              <label htmlFor={id("handling")} className={sellerLabel}>Days to pack and send</label>
              <input id={id("handling")} inputMode="numeric" value={d.handlingDays} onChange={(e) => set("handlingDays", e.target.value)} className={sellerInput} />
            </div>
          </div>
        </fieldset>
      )}

      {!service && (
        <fieldset disabled={!editable || busy} className={`${sellerCard} min-w-0 space-y-5`} data-testid="return-terms">
          <legend className="sr-only">Returns</legend>
          <h2 className="font-display text-xl font-normal text-navy">Returns</h2>
          <p className={sellerHelp}>Buyers see this before they pay, and it&apos;s saved with every order. A change only counts for new orders. Whatever you choose, a buyer can still report an item that never arrives or isn&apos;t as described.</p>
          <div>
            <label htmlFor={id("ret")} className={sellerLabel}>Do you take returns?</label>
            <select id={id("ret")} value={d.returns.accepted} onChange={(e) => setReturns({ accepted: e.target.value as FormDraft["returns"]["accepted"] })} className={sellerInput}>
              <option value="">Choose one</option>
              <option value="yes">Yes, I take returns</option>
              <option value="no">No returns</option>
            </select>
            {d.returns.accepted === "" && <p className={sellerHelp}>You need to choose before you can send the listing for review.</p>}
          </div>
          {d.returns.accepted === "yes" && (
            <div className="grid gap-5 sm:grid-cols-2">
              <div>
                <label htmlFor={id("ret-days")} className={sellerLabel}>Days to return it, counted from delivery</label>
                <input id={id("ret-days")} inputMode="numeric" value={d.returns.windowDays} onChange={(e) => setReturns({ windowDays: e.target.value })} className={sellerInput} />
              </div>
              <div>
                <label htmlFor={id("ret-ship")} className={sellerLabel}>Who pays for return shipping?</label>
                <select id={id("ret-ship")} value={d.returns.shippingPaidBy} onChange={(e) => setReturns({ shippingPaidBy: e.target.value as FormDraft["returns"]["shippingPaidBy"] })} className={sellerInput}>
                  <option value="">Choose one</option>
                  <option value="BUYER">The buyer</option>
                  <option value="SELLER">I do</option>
                </select>
              </div>
              <div>
                <label htmlFor={id("ret-fee")} className={sellerLabel}>Restocking fee, in percent (optional)</label>
                <input id={id("ret-fee")} inputMode="decimal" value={d.returns.feePercent} onChange={(e) => setReturns({ feePercent: e.target.value })} className={sellerInput} aria-describedby={id("ret-fee-help")} />
                <p id={id("ret-fee-help")} className={sellerHelp}>Leave it blank for no fee. We show it to buyers, but it isn&apos;t taken off a refund automatically.</p>
              </div>
            </div>
          )}
          {d.returns.accepted !== "" && (
            <div>
              <label htmlFor={id("ret-note")} className={sellerLabel}>Anything to add about returns (optional)</label>
              <textarea id={id("ret-note")} rows={2} maxLength={RETURN_LIMITS.note} value={d.returns.note} onChange={(e) => setReturns({ note: e.target.value })} className={sellerInput} />
              <p className={sellerHelp}>Plain words only, no links. Up to {RETURN_LIMITS.note} characters.</p>
            </div>
          )}
        </fieldset>
      )}

      {service && (
        <fieldset disabled={!editable || busy} className={`${sellerCard} min-w-0 space-y-5`}>
          <legend className="sr-only">Booking details</legend>
          <h2 className="font-display text-xl font-normal text-navy">Booking details</h2>
          <div className="grid gap-5 sm:grid-cols-2">
            <div>
              <label htmlFor={id("dur")} className={sellerLabel}>How long it takes (minutes)</label>
              <input id={id("dur")} inputMode="numeric" value={d.service.durationMinutes} onChange={(e) => setService({ durationMinutes: e.target.value })} className={sellerInput} />
            </div>
            <div>
              <label htmlFor={id("dep")} className={sellerLabel}>Deposit (percent)</label>
              <input id={id("dep")} inputMode="decimal" value={d.service.depositPercent} onChange={(e) => setService({ depositPercent: e.target.value })} placeholder="25" className={sellerInput} aria-describedby={id("dep-help")} />
              <p id={id("dep-help")} className={sellerHelp}>The share of the price a customer pays when they book. It has to come to at least 50 cents. Use 100 to ask for the full price up front.</p>
              <p role="status" className="text-sm font-semibold text-red-700" data-testid="deposit-warning">{depositWarning}</p>
            </div>
            <div>
              <label htmlFor={id("lead")} className={sellerLabel}>Notice you need (hours)</label>
              <input id={id("lead")} inputMode="numeric" value={d.service.leadTimeHours} onChange={(e) => setService({ leadTimeHours: e.target.value })} className={sellerInput} />
            </div>
            <div>
              <label htmlFor={id("free")} className={sellerLabel}>Free cancellation until (hours before)</label>
              <input id={id("free")} inputMode="numeric" value={d.service.cancelFreeHours} onChange={(e) => setService({ cancelFreeHours: e.target.value })} aria-describedby={id("free-help")} className={sellerInput} />
              <p id={id("free-help")} className={sellerHelp} data-testid="cancel-help">{cancelHelp(d.service.cancelFreeHours, cancelDefault)}</p>
            </div>
          </div>
          {([
            ["cancelPolicyNote", "Cancellation details (optional)"], ["licenseNote", "License details (optional)"],
            ["insuranceNote", "Insurance details (optional)"], ["serviceAreaNote", "Anything to add about where you work (optional)"],
          ] as const).map(([key, label]) => (
            <div key={key}>
              <label htmlFor={id(key)} className={sellerLabel}>{label}</label>
              <textarea id={id(key)} rows={2} maxLength={5000} value={d.service[key]} onChange={(e) => setService({ [key]: e.target.value })} className={sellerInput} />
            </div>
          ))}
          {!listingId && <p className={sellerHelp}>After you save, you&apos;ll add the places you work.</p>}
        </fieldset>
      )}

      <fieldset disabled={!editable || busy} className={`${sellerCard} min-w-0 space-y-4`}>
        <legend className="sr-only">Pictures</legend>
        <h2 className="font-display text-xl font-normal text-navy">Pictures</h2>
        <p className={sellerHelp} data-testid="media-help">
          {onPreviewSite
            ? "This is a test site, so uploads are switched off. Paste a link to a picture on " + ALLOWED_MEDIA_HOSTS.join(" or ") + "."
            : "Uploads aren't available yet. Paste a link to a picture on " + ALLOWED_MEDIA_HOSTS.join(" or ") + ". Pictures from other sites can't be shown, so those links are refused."}
        </p>
        {d.media.length === 0 && <p className="text-sm text-ink">{physical ? "No pictures yet. A physical item needs at least one before you can send it for review." : "No pictures yet. Listings with a picture are easier to trust."}</p>}
        <ul className="space-y-3">
          {d.media.map((m, i) => (
            <li key={i} className="flex flex-wrap items-end gap-3">
              <div>
                <label htmlFor={id("m-kind-" + i)} className={sellerLabel}>Type</label>
                <select id={id("m-kind-" + i)} value={m.kind} onChange={(e) => setMedia(i, { kind: e.target.value as "IMAGE" | "VIDEO" })} className={sellerInput}>
                  <option value="IMAGE">Picture</option>
                  <option value="VIDEO">Video</option>
                </select>
              </div>
              <div className="min-w-[14rem] flex-1">
                <label htmlFor={id("m-url-" + i)} className={sellerLabel}>Link {i === 0 ? "(this one is the main picture)" : ""}</label>
                <input id={id("m-url-" + i)} type="url" value={m.url} onChange={(e) => setMedia(i, { url: e.target.value })} placeholder="https://res.cloudinary.com/..." className={sellerInput} />
              </div>
              <div className="flex gap-2">
                <button type="button" disabled={i === 0} onClick={() => { setD((p) => { const media = [...p.media]; [media[i - 1], media[i]] = [media[i], media[i - 1]]; return { ...p, media }; }); setSaved(null); }} className={sellerQuietBtn} aria-label={"Move picture " + (i + 1) + " up"}>Up</button>
                <button type="button" onClick={() => { setD((p) => ({ ...p, media: p.media.filter((_, j) => j !== i) })); setSaved(null); }} className={sellerQuietBtn} aria-label={"Remove picture " + (i + 1)}>Remove</button>
              </div>
            </li>
          ))}
        </ul>
        <button type="button" disabled={d.media.length >= MAX_MEDIA_PER_LISTING} onClick={() => { setD((p) => ({ ...p, media: [...p.media, { kind: "IMAGE", url: "" }] })); setSaved(null); }} className={sellerQuietBtn}>Add a picture</button>
      </fieldset>

      {warn && <p role="status" className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-900">{warn}</p>}
      {editable ? (
        <div>
          <p className="mb-3 text-sm text-ink">Check the <Link href={POLICY_URL} className="font-semibold text-navy underline">Prohibited Items Policy</Link> before you submit.</p>
          <button type="submit" disabled={busy} className={sellerPrimaryBtn}>{saveLabel}</button>
          {error && <FormMessage ok={false}>{error}</FormMessage>}
          {saved && <FormMessage ok>{saved}</FormMessage>}
        </div>
      ) : (
        <p className="text-sm text-ink-soft">{status === "PENDING_REVIEW" ? "This listing is waiting for review, so it can't be changed right now." : "Only the shop's owner or a manager can change listings."}</p>
      )}
    </form>
  );
}
