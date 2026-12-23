import { useState } from "react";

export interface GalleryItem {
  id: string;
  kind: "IMAGE" | "VIDEO";
  url: string;
}

// Thumbnails under the main cover. Click one to see it large; videos play in place.
export function ProductGallery({ items, name }: { items: GalleryItem[]; name: string }) {
  const [activeId, setActiveId] = useState<string | null>(null);
  if (items.length === 0) return null;
  const active = items.find((i) => i.id === activeId) ?? null;

  return (
    <div className="mt-4">
      {active && (
        <div className="mb-3 overflow-hidden rounded-2xl bg-white p-3 shadow-[0_20px_45px_-20px_rgba(20,40,56,0.25)]">
          {active.kind === "VIDEO" ? (
            <video key={active.id} src={active.url} controls playsInline className="max-h-[420px] w-full rounded-lg bg-black" />
          ) : (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={active.url} alt={`${name}, larger view`} className="mx-auto max-h-[420px] w-auto max-w-full object-contain" />
          )}
        </div>
      )}
      <ul className="flex flex-wrap gap-2">
        {items.map((m, i) => (
          <li key={m.id}>
            <button
              type="button"
              onClick={() => setActiveId(m.id === activeId ? null : m.id)}
              aria-label={m.kind === "VIDEO" ? `Play video ${i + 1}` : `View picture ${i + 1}`}
              className={`relative block h-16 w-16 overflow-hidden rounded-lg border-2 bg-white ${m.id === activeId ? "border-amber" : "border-transparent hover:border-navy/30"}`}
            >
              {m.kind === "VIDEO" ? (
                <>
                  <video src={m.url} muted preload="metadata" className="h-full w-full object-cover" />
                  <span className="absolute inset-0 flex items-center justify-center bg-black/30 text-lg text-white">▶</span>
                </>
              ) : (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={m.url} alt="" className="rounded-xl h-full w-full object-cover" />
              )}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
