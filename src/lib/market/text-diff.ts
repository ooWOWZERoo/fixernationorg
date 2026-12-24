// Line diff for comparing two document versions. Pure: no imports.

export type DiffLine = { type: "same" | "added" | "removed"; text: string };

// Documents are a few hundred lines. Past this we skip the comparison rather
// than build a very large table.
export const MAX_DIFF_LINES = 2000;

function toLines(text: string): string[] {
  return text.replace(/\r\n?/g, "\n").split("\n");
}

/** Returns null when either text is too long to compare. */
export function diffLines(before: string, after: string): DiffLine[] | null {
  const a = toLines(before);
  const b = toLines(after);
  if (a.length > MAX_DIFF_LINES || b.length > MAX_DIFF_LINES) return null;

  // Trim the shared start and end so the table only covers what changed.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);

  const rows = midA.length + 1;
  const cols = midB.length + 1;
  const lcs = Array.from({ length: rows }, () => new Array<number>(cols).fill(0));
  for (let i = midA.length - 1; i >= 0; i--) {
    for (let j = midB.length - 1; j >= 0; j--) {
      lcs[i][j] = midA[i] === midB[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }

  const out: DiffLine[] = a.slice(0, start).map((text) => ({ type: "same", text }));
  let i = 0;
  let j = 0;
  while (i < midA.length || j < midB.length) {
    if (i < midA.length && j < midB.length && midA[i] === midB[j]) {
      out.push({ type: "same", text: midA[i] });
      i++;
      j++;
    } else if (i < midA.length && (j === midB.length || lcs[i + 1][j] >= lcs[i][j + 1])) {
      out.push({ type: "removed", text: midA[i++] });
    } else {
      out.push({ type: "added", text: midB[j++] });
    }
  }
  for (const text of a.slice(endA)) out.push({ type: "same", text });
  return out;
}

export function diffSummary(lines: DiffLine[]): { added: number; removed: number } {
  return {
    added: lines.filter((l) => l.type === "added").length,
    removed: lines.filter((l) => l.type === "removed").length,
  };
}
