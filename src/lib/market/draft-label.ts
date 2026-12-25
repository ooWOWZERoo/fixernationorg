// Documents that haven't been through counsel carry a "DRAFT, not counsel
// reviewed" line at the top, usually just under the title. There is no column for it, so the text itself is the signal.
// Pure: no imports.

const LABEL = /^[\s#>*_-]*DRAFT[,.:;]?\s+not\s+counsel[\s-]+reviewed/i;

/** How many non-empty lines from the top are searched. */
const SEARCH_LINES = 10;

export function isDraftLabelled(body: string): boolean {
  const top = body.split(/\r?\n/).filter((line) => line.trim() !== "").slice(0, SEARCH_LINES);
  return top.some((line) => LABEL.test(line));
}
