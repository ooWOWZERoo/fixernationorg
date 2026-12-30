import { useState } from "react";
import { StatusChip } from "@/components/dashboard/parts";
import { ConfirmDialog, apiRequest, cardCls, inputCls, primaryBtn, quietBtn } from "@/components/admin/market/ui";
import { DOC_NAMES, MAX_DOC_VALUE, type DocValueKey, type DocValueState } from "@/lib/market/doc-values-core";

type Note = { key: DocValueKey; ok: boolean; text: string };

const inDays = (v: DocValueState, text: string) => (v.kind === "days" ? text + (text === "1" ? " day" : " days") : text);
const usedInText = (v: DocValueState) => (v.usedIn.length > 0 ? "Used in: " + v.usedIn.map((d) => DOC_NAMES[d]).join(", ") + "." : "No document uses this yet.");

/** The values that replace the markers in the documents. Closed at first, so the versions below stay in reach. */
export function DocValuesForm({ initial, canEdit }: { initial: DocValueState[]; canEdit: boolean }) {
  const [values, setValues] = useState(initial);
  const [drafts, setDrafts] = useState<Partial<Record<DocValueKey, string>>>({});
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note | null>(null);
  const [clearing, setClearing] = useState<DocValueState | null>(null);

  const draftOf = (v: DocValueState) => drafts[v.key] ?? v.stored ?? "";
  const changed = values.filter((v) => draftOf(v).trim() !== "" && draftOf(v) !== (v.stored ?? ""));
  const unset = values.filter((v) => !v.configured);
  const fillable = unset.filter((v) => v.recommended !== null && !drafts[v.key]);

  async function post(key: DocValueKey, value: string | null) {
    const res = await apiRequest<{ values: DocValueState[] }>("/api/admin/market/doc-values", { method: "POST", body: { key, value } });
    if (res.ok) {
      setValues(res.data.values);
      setDrafts((d) => ({ ...d, [key]: undefined }));
    }
    return res;
  }

  async function saveOne(v: DocValueState, value: string | null) {
    setBusy(true);
    setNote(null);
    const res = await post(v.key, value);
    setNote({ key: v.key, ok: res.ok, text: res.ok ? (value === null ? "Cleared." : "Saved.") : res.error });
    setBusy(false);
  }

  async function saveAll() {
    setBusy(true);
    setNote(null);
    for (const v of changed) {
      const res = await post(v.key, draftOf(v));
      if (!res.ok) {
        setNote({ key: v.key, ok: false, text: res.error });
        break;
      }
    }
    setBusy(false);
  }

  /** Fills the empty boxes only. Nothing is saved until someone presses Save. */
  function fillAll() {
    setDrafts((d) => ({ ...d, ...Object.fromEntries(fillable.map((v) => [v.key, v.recommended as string])) }));
    setOpen(true);
  }

  return (
    <section aria-labelledby="doc-values-title" className={`${cardCls} mb-6`} data-testid="doc-values">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-3xl">
          <h2 id="doc-values-title" className="font-display text-xl font-normal text-slate-900 dark:text-slate-100">Document values</h2>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
            The names, dates and numbers that fill the blanks in the documents. They go into the text when you save a draft. Versions you&apos;ve already saved don&apos;t change.
          </p>
        </div>
        <button type="button" className={quietBtn} aria-expanded={open} aria-controls="doc-values-list" onClick={() => setOpen(!open)}>
          {open ? "Hide the values" : "Show the values"}
        </button>
      </div>

      {unset.length > 0 ? (
        <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100" data-testid="doc-values-unset">
          <p className="font-semibold">{unset.length} of {values.length} values {unset.length === 1 ? "isn't" : "aren't"} set. A draft that needs one of them can&apos;t be saved.</p>
          <ul className="mt-1 list-disc pl-5">
            {unset.map((v) => <li key={v.key}>{v.label}{v.usedIn.length === 0 && " (no document uses this yet)"}</li>)}
          </ul>
        </div>
      ) : (
        <p className="mt-4 text-sm font-semibold text-forest dark:text-green-300">Every value is set.</p>
      )}

      {canEdit ? (
        <div className="mt-4 flex flex-wrap gap-2">
          <button type="button" className={quietBtn} onClick={fillAll} disabled={busy || fillable.length === 0}>Fill the empty fields with the recommended values</button>
          <button type="button" className={primaryBtn} onClick={saveAll} disabled={busy || changed.length === 0}>
            {busy ? "Saving..." : changed.length === 0 ? "Nothing to save" : "Save " + changed.length + (changed.length === 1 ? " change" : " changes")}
          </button>
        </div>
      ) : (
        <p className="mt-3 text-xs text-slate-500 dark:text-slate-300">Only a Super Admin can change these. You can still read everything.</p>
      )}

      <ul id="doc-values-list" hidden={!open} className="mt-4 divide-y divide-slate-200 border-t border-slate-200 dark:divide-slate-700 dark:border-slate-700">
        {values.map((v) => (
          <ValueRow
            key={v.key}
            v={v}
            value={draftOf(v)}
            canEdit={canEdit}
            busy={busy}
            note={note?.key === v.key ? note : null}
            onChange={(text) => setDrafts((d) => ({ ...d, [v.key]: text }))}
            onSave={() => saveOne(v, draftOf(v))}
            onClear={() => setClearing(v)}
          />
        ))}
      </ul>

      <ConfirmDialog
        open={clearing !== null}
        title="Clear this value?"
        confirmLabel="Clear it"
        tone="danger"
        onCancel={() => setClearing(null)}
        onConfirm={() => {
          const v = clearing;
          setClearing(null);
          if (v) saveOne(v, null);
        }}
      >
        <p>{clearing ? "\"" + clearing.label + "\" will go back to not set. New drafts that need it can't be saved until someone sets it again." : ""}</p>
      </ConfirmDialog>
    </section>
  );
}

function ValueRow({ v, value, canEdit, busy, note, onChange, onSave, onClear }: {
  v: DocValueState; value: string; canEdit: boolean; busy: boolean; note: Note | null;
  onChange: (text: string) => void; onSave: () => void; onClear: () => void;
}) {
  const id = "docvalue-" + v.key;
  const isDirty = value.trim() !== "" && value !== (v.stored ?? "");
  const shared = { id, value, disabled: !canEdit || busy, "aria-describedby": id + "-help" };
  const chip = v.configured ? <StatusChip tone="ok">Set</StatusChip> : v.problem ? <StatusChip tone="action">Needs fixing</StatusChip> : <StatusChip tone="watch">Not set</StatusChip>;

  return (
    <li className="py-4" data-testid={id}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label htmlFor={id} className="text-sm font-semibold text-slate-900 dark:text-white">{v.label}</label>
        {chip}
      </div>
      <p id={id + "-help"} className="mt-0.5 text-xs text-slate-600 dark:text-slate-300">{v.help}</p>
      <div className="mt-2">
        {v.kind === "days" && (
          <span className="flex items-center gap-2">
            <input {...shared} type="number" inputMode="numeric" step={1} min={1} max={3650} onChange={(e) => onChange(e.target.value)} className={inputCls + " !w-28 tabular-nums"} />
            <span className="text-sm text-slate-600 dark:text-slate-300">days</span>
          </span>
        )}
        {v.kind === "date" && <input {...shared} type="date" onChange={(e) => onChange(e.target.value)} className={inputCls + " !w-48"} />}
        {(v.kind === "text" || v.kind === "money_text") && <textarea {...shared} rows={2} maxLength={MAX_DOC_VALUE} onChange={(e) => onChange(e.target.value)} className={inputCls} />}
      </div>
      <p className="mt-2 text-xs text-slate-600 dark:text-slate-300">
        Now: {v.stored === null ? "Not set" : inDays(v, v.stored)}
      </p>
      <p className="text-xs text-slate-600 dark:text-slate-300">
        {v.recommended === null ? "No recommended value. The owner has to give this one." : "Recommended: " + inDays(v, v.recommended)}
      </p>
      <p className="text-xs text-slate-600 dark:text-slate-300">{usedInText(v)}</p>
      {canEdit && (
        <div className="mt-2 flex flex-wrap gap-2">
          <button type="button" onClick={onSave} disabled={busy || !isDirty} aria-label={"Save " + v.label} className={quietBtn}>Save</button>
          {v.recommended !== null && value !== v.recommended && <button type="button" onClick={() => onChange(v.recommended as string)} disabled={busy} className={quietBtn}>Use the recommended value</button>}
          {v.stored !== null && <button type="button" onClick={onClear} disabled={busy} className={quietBtn}>Clear</button>}
        </div>
      )}
      <p role="status" className={`text-sm ${note ? "mt-2" : ""} ${note?.ok ? "text-forest dark:text-green-300" : "text-red-700 dark:text-red-300"}`}>{note?.text ?? v.problem ?? ""}</p>
    </li>
  );
}
