import { useState } from "react";
import { StatusChip } from "@/components/dashboard/parts";
import { ConfirmDialog, apiRequest, cardCls, inputCls, primaryBtn, quietBtn } from "@/components/admin/market/ui";
import { POLICY_GROUPS, formatPolicyValue, type PolicyKey, type PolicyState } from "@/lib/market/policy-core";

type Note = { key: PolicyKey; ok: boolean; text: string };

export function PolicyForm({ initial, canEdit }: { initial: PolicyState[]; canEdit: boolean }) {
  const [policies, setPolicies] = useState(initial);
  const [drafts, setDrafts] = useState<Partial<Record<PolicyKey, string>>>({});
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note | null>(null);
  const [clearing, setClearing] = useState<PolicyState | null>(null);

  const draftOf = (p: PolicyState) => drafts[p.key] ?? p.stored ?? "";
  const dirty = (p: PolicyState) => draftOf(p) !== (p.stored ?? "") && draftOf(p) !== "";
  const changed = policies.filter(dirty);
  const setDraft = (key: PolicyKey, v: string) => setDrafts((d) => ({ ...d, [key]: v }));

  async function post(key: PolicyKey, value: string | null) {
    const res = await apiRequest<{ policies: PolicyState[] }>("/api/admin/market/policy", { method: "POST", body: { key, value } });
    if (res.ok) {
      setPolicies(res.data.policies);
      setDrafts((d) => ({ ...d, [key]: undefined }));
    }
    return res;
  }

  async function saveOne(p: PolicyState, value: string | null) {
    setBusy(true);
    setNote(null);
    const res = await post(p.key, value);
    setNote({ key: p.key, ok: res.ok, text: res.ok ? (value === null ? "Cleared. The feature that needs it is off again." : "Saved.") : res.error });
    setBusy(false);
  }

  async function saveAll() {
    setBusy(true);
    setNote(null);
    for (const p of changed) {
      const res = await post(p.key, draftOf(p));
      if (!res.ok) {
        setNote({ key: p.key, ok: false, text: res.error });
        break;
      }
    }
    setBusy(false);
  }

  /** Fills the empty boxes only. Nothing is saved until someone presses Save. */
  function fillAll() {
    const next: Partial<Record<PolicyKey, string>> = { ...drafts };
    for (const p of policies) if (!p.configured && !next[p.key]) next[p.key] = p.recommended;
    setDrafts(next);
  }

  const emptyCount = policies.filter((p) => !p.configured).length;

  return (
    <div className="space-y-6">
      <section aria-labelledby="policy-summary" className={cardCls}>
        <h2 id="policy-summary" className="font-display text-xl font-normal text-slate-900 dark:text-slate-100">
          {emptyCount === 0 ? "Every policy is set" : emptyCount + " of " + policies.length + " policies aren't set yet"}
        </h2>
        <p className="mt-1 max-w-3xl text-sm text-slate-600 dark:text-slate-300">
          Each one starts empty. A feature that needs a policy stays off until it has a value. The recommended values are suggestions for you to confirm. Nothing here is used until you save it.
        </p>
        {canEdit && (
          <div className="mt-4 flex flex-wrap gap-2">
            <button type="button" className={quietBtn} onClick={fillAll} disabled={busy || emptyCount === 0}>Fill the empty fields with the recommended values</button>
            <button type="button" className={primaryBtn} onClick={saveAll} disabled={busy || changed.length === 0}>
              {busy ? "Saving..." : changed.length === 0 ? "Nothing to save" : "Save " + changed.length + (changed.length === 1 ? " change" : " changes")}
            </button>
          </div>
        )}
        {!canEdit && <p className="mt-3 text-xs text-slate-500 dark:text-slate-300">Only a Super Admin can change these. You can still read everything.</p>}
      </section>

      {POLICY_GROUPS.map((group) => (
        <section key={group} aria-labelledby={"group-" + group.replace(/\W+/g, "-")} className={cardCls}>
          <h2 id={"group-" + group.replace(/\W+/g, "-")} className="font-display text-xl font-normal text-slate-900 dark:text-slate-100">{group}</h2>
          <ul className="mt-3 divide-y divide-slate-200 dark:divide-slate-700">
            {policies.filter((p) => p.group === group).map((p) => (
              <PolicyRow
                key={p.key}
                p={p}
                value={draftOf(p)}
                canEdit={canEdit}
                busy={busy}
                note={note?.key === p.key ? note : null}
                onChange={(v) => setDraft(p.key, v)}
                onSave={() => saveOne(p, draftOf(p))}
                onClear={() => setClearing(p)}
              />
            ))}
          </ul>
        </section>
      ))}

      <ConfirmDialog
        open={clearing !== null}
        title="Clear this policy?"
        confirmLabel="Clear it"
        tone="danger"
        onCancel={() => setClearing(null)}
        onConfirm={() => {
          const p = clearing;
          setClearing(null);
          if (p) saveOne(p, null);
        }}
      >
        <p>
          {clearing ? clearing.label + " will go back to not set, and " + clearing.keepsOff.feature.toLowerCase() + " (" + clearing.keepsOff.sprint + ") will turn off until someone sets it again." : ""}
        </p>
      </ConfirmDialog>
    </div>
  );
}

function PolicyRow({ p, value, canEdit, busy, note, onChange, onSave, onClear }: {
  p: PolicyState; value: string; canEdit: boolean; busy: boolean; note: Note | null;
  onChange: (v: string) => void; onSave: () => void; onClear: () => void;
}) {
  const id = "policy-" + p.key.replace(/\./g, "-");
  const isDirty = value !== (p.stored ?? "") && value !== "";
  const spec = p.spec;
  const disabled = !canEdit || busy;
  const chip = p.configured ? <StatusChip tone="ok">Set</StatusChip> : p.problem && p.stored ? <StatusChip tone="action">Needs fixing</StatusChip> : <StatusChip tone="watch">Not set</StatusChip>;

  return (
    <li className="py-4" data-testid={"policy-" + p.key}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label htmlFor={id} className="text-sm font-semibold text-slate-900 dark:text-white">{p.label}</label>
        {chip}
      </div>
      <p id={id + "-help"} className="mt-0.5 text-xs text-slate-600 dark:text-slate-300">{p.help}</p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {spec.type === "int" && (
          <>
            <input id={id} type="number" inputMode="numeric" step={1} min={spec.min} max={spec.max} aria-describedby={id + "-help"} value={value} placeholder={p.recommended} disabled={disabled}
              onChange={(e) => onChange(e.target.value)} className={inputCls + " !w-28 tabular-nums"} />
            <span className="text-sm text-slate-600 dark:text-slate-300">{spec.unit}</span>
          </>
        )}
        {spec.type === "bool" && (
          <select id={id} aria-describedby={id + "-help"} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} className={inputCls + " !w-40"}>
            <option value="">Not set</option>
            <option value="1">On</option>
            <option value="0">Off</option>
          </select>
        )}
        {spec.type === "enum" && (
          <select id={id} aria-describedby={id + "-help"} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} className={inputCls + " max-w-full sm:!w-auto"}>
            <option value="">Not set</option>
            {spec.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        )}
        {spec.type === "set" && (
          <fieldset id={id} aria-describedby={id + "-help"} disabled={disabled} className="flex flex-wrap gap-x-4 gap-y-1">
            <legend className="sr-only">{p.label}</legend>
            {spec.options.map((o) => {
              const chosen = value === "" ? [] : value.split(",");
              const on = chosen.includes(o.value);
              return (
                <label key={o.value} className="flex items-center gap-2 text-sm text-slate-800 dark:text-slate-100">
                  <input type="checkbox" checked={on} className="h-4 w-4 rounded border-slate-300"
                    onChange={(e) => {
                      const next = spec.options.map((x) => x.value).filter((v) => (v === o.value ? e.target.checked : chosen.includes(v)));
                      onChange(next.join(","));
                    }} />
                  {o.label}
                </label>
              );
            })}
          </fieldset>
        )}
        {canEdit && isDirty && <button type="button" onClick={onSave} disabled={busy} aria-label={"Save " + p.label} className={quietBtn}>Save</button>}
        {canEdit && value !== p.recommended && <button type="button" onClick={() => onChange(p.recommended)} disabled={busy} className={quietBtn}>Use the recommended value</button>}
        {canEdit && p.configured && <button type="button" onClick={onClear} disabled={busy} className={quietBtn}>Clear</button>}
      </div>
      <p className="mt-2 text-xs text-slate-600 dark:text-slate-300">
        Recommended: {formatPolicyValue(spec, p.recommended)} ({p.decision}).
        {p.approvedRule ? " Follows an approved rule: " + p.approvedRule + "." : " The owner hasn't approved a rule for this yet."}
      </p>
      {!p.configured && (
        <p className="text-xs font-semibold text-amber-800 dark:text-amber-200">
          Until this is set, {p.keepsOff.feature.toLowerCase()} stays off ({p.keepsOff.sprint}).
        </p>
      )}
      <p role="status" className={`text-sm ${note ? "mt-2" : ""} ${note?.ok ? "text-forest dark:text-green-300" : "text-red-700 dark:text-red-300"}`}>{note?.text ?? (p.problem && p.stored ? p.problem : "")}</p>
    </li>
  );
}
