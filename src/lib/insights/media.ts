// Summary text for the admin Media library page. Pure.

export interface TypeCount {
  mimeType: string;
  count: number;
}

// "image/svg+xml" -> "SVG", "image/jpeg" -> "JPEG", "application/pdf" -> "PDF"
export function mimeLabel(mimeType: string): string {
  const sub = mimeType.split("/")[1] ?? mimeType;
  return sub.split("+")[0].toUpperCase();
}

// "PNG 40 · JPEG 20 · WEBP 4", biggest first. Types that share a label are added together.
export function typeBreakdown(types: TypeCount[]): string {
  const byLabel = new Map<string, number>();
  for (const t of types) {
    const label = mimeLabel(t.mimeType);
    byLabel.set(label, (byLabel.get(label) ?? 0) + t.count);
  }
  return Array.from(byLabel.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([label, count]) => `${label} ${count.toLocaleString()}`)
    .join(" · ");
}
