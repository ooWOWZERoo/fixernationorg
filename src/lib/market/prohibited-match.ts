// Finds the rules a listing's text matches. Advice for the reviewer only: no caller may reject or hide on a match.
//
// The text is cut into words and compared word by word, never searched with a pattern built from the list. That keeps
// "gun" out of "begun", and the time it takes grows only with the length of the text.
//
// Handled: capitals, accents, full-width letters, invisible characters, look-alike Cyrillic and Greek letters, plurals,
// hyphens and dots inside a phrase, spaced-out single letters ("g u n"), and digits or symbols for letters ("c0caine",
// "v@pe").
// Not handled: misspellings ("cocane"), slang, other languages, words in pictures, letters joined to other words
// ("buyguns"), a word split into bigger pieces ("coc aine"), and meaning ("this is not a gun" still matches). A reviewer
// reads every listing, so a miss here isn't an approval.
import type { CredentialKind } from "./credential-rules";
import { RULE_LIST_VERSION, type PolicyCategoryId, type Severity } from "./prohibited-policy";
import { PROHIBITED_RULES, type ProhibitedRule } from "./prohibited-rules";

export interface RuleHit {
  id: string;
  category: PolicyCategoryId;
  severity: Severity;
  label: string;
  notes: string;
  requiresCredentialKind: CredentialKind | null;
  /** The rule's own keywords that matched, not the seller's text. */
  matched: string[];
}

const LOOKALIKES: Record<string, string> = {
  а: "a", в: "b", е: "e", о: "o", р: "p", с: "c", у: "y", х: "x", і: "i", ј: "j", ѕ: "s", к: "k", м: "m", н: "h", т: "t", ԁ: "d", ɡ: "g", ո: "n",
  α: "a", ο: "o", ρ: "p", ν: "v", ι: "i", κ: "k", τ: "t", υ: "u",
};
/** Stands for the end of a sentence or a list item, so a phrase never runs across one. */
const BREAK = "|";

/** Lowercase words with everything decorative taken out. */
export function words(text: string): string[] {
  const plain = Array.from(text.normalize("NFKD").toLowerCase(), (ch) => LOOKALIKES[ch] ?? ch).join("")
    .replace(/[\p{M}\p{Cf}]/gu, "")
    .replace(/['\u2018\u2019`]/g, "")
    .replace(/(?<=[a-z])@(?=[a-z])/g, "a")
    .replace(/(?<=[a-z])\$(?=[a-z])/g, "s")
    .replace(/[.,:;!?](?=\s|$)|[\n\r;|()[\]\u2022]/g, " " + BREAK + " ");
  return plain.split(/[^a-z0-9|]+/).filter((w) => w !== "");
}

const LEET: Record<string, string> = { "0": "o", "3": "e", "4": "a", "5": "s", "7": "t" };
/** The word as it would read with its digits turned into letters. Only for words of four characters or more that mix both. */
function unleet(word: string): string[] {
  if (word.length < 4 || !/[a-z]/.test(word) || !/[0-9]/.test(word)) return [];
  const base = word.replace(/[03457]/g, (d) => LEET[d]);
  return [...new Set([base.replace(/1/g, "i"), base.replace(/1/g, "l")])].filter((w) => !/[0-9]/.test(w));
}

const singular = (w: string): string[] => {
  const out = [w];
  if (w.length > 2 && w.endsWith("s")) out.push(w.slice(0, -1));
  if (w.length > 4 && w.endsWith("es")) out.push(w.slice(0, -2));
  if (w.length > 4 && w.endsWith("ies")) out.push(w.slice(0, -3) + "y");
  if (w.length > 4 && w.endsWith("ves")) out.push(w.slice(0, -3) + "fe");
  return out;
};

interface Phrase {
  parts: string[];
  text: string;
}
interface CompiledRule {
  rule: ProhibitedRule;
  allow: Phrase[];
}
interface Entry {
  phrase: Phrase;
  compiled: CompiledRule;
}
type Index = Map<string, Entry[]>;

const phrase = (text: string): Phrase => ({ parts: words(text), text });

function compile(rules: readonly ProhibitedRule[]): Index {
  const index: Index = new Map();
  for (const rule of rules) {
    const compiled = { rule, allow: (rule.allow ?? []).map(phrase) };
    for (const keyword of rule.keywords) {
      const p = phrase(keyword);
      if (p.parts.length === 0) continue;
      const list = index.get(p.parts[0]) ?? [];
      list.push({ phrase: p, compiled });
      index.set(p.parts[0], list);
    }
  }
  return index;
}

interface Token {
  /** Every way this word may be read: as written, singular, digits as letters. */
  forms: Set<string>;
  /** Made by joining single letters, as in "g u n". */
  joined?: boolean;
}

/** Joins three or more single letters in a row, so "g u n" reads as "gun". */
function joinLetters(list: string[]): Token[] {
  const out: Token[] = [];
  for (let i = 0; i < list.length; ) {
    let end = i;
    while (end < list.length && /^[a-z]$/.test(list[end])) end++;
    if (end - i >= 3) {
      out.push({ forms: new Set(singular(list.slice(i, end).join(""))), joined: true });
      i = end;
    } else {
      out.push({ forms: new Set([list[i], ...unleet(list[i])].flatMap(singular)) });
      i++;
    }
  }
  return out;
}

const fits = (tokens: Token[], at: number, parts: string[]): boolean =>
  at >= 0 && at + parts.length <= tokens.length && parts.every((p, i) => tokens[at + i].forms.has(p));

/** True when an ordinary phrase covers the match, like "glue gun" around "gun". "Nicotine free shipping" is not "nicotine free". */
function allowed(tokens: Token[], at: number, length: number, allow: Phrase[]): boolean {
  return allow.some(({ parts }) => {
    for (let start = at + length - parts.length; start <= at; start++) {
      if (!fits(tokens, start, parts)) continue;
      const next = tokens[start + parts.length];
      if (parts[parts.length - 1] === "free" && next && ["shipping", "delivery", "gift", "sample"].some((w) => next.forms.has(w))) continue;
      return true;
    }
    return false;
  });
}

const DEFAULT_INDEX = compile(PROHIBITED_RULES);

/** The rules this text matches, in list order, each once. Never-allowed rules come first. */
export function matchRules(text: string, rules: readonly ProhibitedRule[] = PROHIBITED_RULES): RuleHit[] {
  const index = rules === PROHIBITED_RULES ? DEFAULT_INDEX : compile(rules);
  const tokens = joinLetters(words(text));
  const found = new Map<string, Set<string>>();
  tokens.forEach((token, at) => {
    for (const form of token.forms) {
      for (const { phrase: p, compiled } of index.get(form) ?? []) {
        if (!fits(tokens, at, p.parts) || allowed(tokens, at, p.parts.length, compiled.allow)) continue;
        const id = compiled.rule.id;
        found.set(id, (found.get(id) ?? new Set()).add(p.text));
      }
    }
  });
  const hits = rules.filter((r) => found.has(r.id)).map((r): RuleHit => ({
    id: r.id, category: r.category, severity: r.severity, label: r.label, notes: r.notes,
    requiresCredentialKind: r.requiresCredentialKind ?? null, matched: r.keywords.filter((k) => found.get(r.id)?.has(k)),
  }));
  return [...hits.filter((h) => h.severity === "PROHIBITED"), ...hits.filter((h) => h.severity === "RESTRICTED")];
}

/** The parts of a listing that the rules read. */
export interface ListingWords {
  title: string;
  description: string;
  variants: readonly { label: string }[];
  serviceDetail?: { cancelPolicyNote?: string | null; licenseNote?: string | null; insuranceNote?: string | null; serviceAreaNote?: string | null } | null;
}

export function matchListing(l: ListingWords): RuleHit[] {
  const s = l.serviceDetail;
  return matchRules([l.title, l.description, ...l.variants.map((v) => v.label), s?.cancelPolicyNote, s?.licenseNote, s?.insuranceNote, s?.serviceAreaNote].filter(Boolean).join("\n"));
}

/** For the audit log: rule ids and the list version, never the seller's words. Nothing at all when no rule matched. */
export function ruleAuditMetadata(l: ListingWords): { flaggedRuleIds?: string[]; ruleListVersion?: string } {
  const ids = matchListing(l).map((h) => h.id);
  return ids.length === 0 ? {} : { flaggedRuleIds: ids, ruleListVersion: RULE_LIST_VERSION };
}
