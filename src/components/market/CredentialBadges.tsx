import type { Badge } from "@/lib/market/credential-rules";

/** Checked-credential badges: what was checked and when, and nothing more. */
export function CredentialBadges({ badges, heading }: { badges: Badge[]; heading?: string }) {
  if (badges.length === 0) return null;
  return (
    <div data-testid="credential-badges">
      {heading && <p className="text-xs font-extrabold uppercase tracking-wider text-ink-soft">{heading}</p>}
      <ul className="mt-2 space-y-2">
        {badges.map((b) => (
          <li key={b.kind + b.text}>
            <span data-testid="credential-badge" className="inline-block rounded-full bg-forest px-3 py-1 text-sm font-bold text-white">{b.text}</span>
            {b.note && <span className="mt-1 block text-sm text-ink-soft">{b.note}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}
