import { useEffect, useRef } from "react";

/**
 * A panel that slides in from the right over the page. Uses the browser dialog, so focus stays
 * inside it and Escape closes it. The caller keeps what's open in the address, so Back works.
 */
export function SlideOut({ open, title, eyebrow, onClose, children }: { open: boolean; title: string; eyebrow?: string; onClose: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    if (!open && el.open) el.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      aria-labelledby="slide-out-title"
      data-testid="slide-out"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
      className="fixed inset-y-0 left-auto right-0 m-0 h-full max-h-full w-full max-w-2xl overflow-y-auto border-l border-slate-200 bg-white p-0 text-slate-800 shadow-2xl backdrop:bg-slate-900/50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
    >
      {open && (
        <div className="p-5 sm:p-6">
          <div className="mb-4 flex items-start justify-between gap-3">
            <div className="min-w-0">
              {eyebrow && <p className="text-xs font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-300">{eyebrow}</p>}
              <h2 id="slide-out-title" className="break-words font-display text-2xl font-normal text-slate-900 dark:text-white">{title}</h2>
            </div>
            <button type="button" onClick={onClose} className="shrink-0 rounded-lg border border-slate-200 px-3 py-1.5 text-sm font-semibold text-navy hover:bg-slate-50 dark:border-slate-600 dark:text-sky-200 dark:hover:bg-slate-700">
              Close
            </button>
          </div>
          {children}
        </div>
      )}
    </dialog>
  );
}
