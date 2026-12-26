import type { ReturnText } from "@/lib/market/return-terms";

/** A seller's own return terms, the same wherever they're shown. The note is their text, so it's only ever printed as text. */
export function ReturnTermsText({ returns: r, className = "" }: { returns: ReturnText; className?: string }) {
  return (
    <div className={className} data-testid="return-terms-text">
      {r.lines.map((l) => <span key={l} className="block">{l}</span>)}
      {r.note && <span className="mt-1 block whitespace-pre-line break-words">The seller adds: {r.note}</span>}
    </div>
  );
}
