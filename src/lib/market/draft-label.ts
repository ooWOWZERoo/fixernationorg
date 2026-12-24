// Documents that haven't been through counsel start with a "DRAFT, not counsel
// reviewed" line. There is no column for it, so the text itself is the signal.
// Pure: no imports.

const LABEL = /^[\s#>*_-]*DRAFT[,.:;]?\s+not\s+counsel[\s-]+reviewed/i;

export function isDraftLabelled(body: string): boolean {
  return LABEL.test(body);
}
