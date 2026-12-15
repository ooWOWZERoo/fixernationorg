import { parsePlainText } from "@/lib/release-notes";

// Renders stored plain text as escaped React text (never as HTML).
export function ReleaseNoteText({ text }: { text: string | null }) {
  const blocks = parsePlainText(text);
  return (
    <div className="space-y-3">
      {blocks.map((block, i) =>
        block.type === "ul" ? (
          <ul key={i} className="list-disc space-y-1.5 pl-5 text-base leading-relaxed text-ink">
            {block.items.map((item, j) => (
              <li key={j}>{item}</li>
            ))}
          </ul>
        ) : (
          <p key={i} className="text-base leading-relaxed text-ink">
            {block.text}
          </p>
        ),
      )}
    </div>
  );
}
