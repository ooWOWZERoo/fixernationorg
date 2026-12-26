// Verified-purchase reviews: what a buyer may write, who may write it, how it is shown and how it is counted.
// Pure: no database, so the rules can be tested as they are.
//
// Moderation is blind to sentiment. A review or reply can be turned down for one of six reasons and no other
// (16 CFR 465.7 names grounds like these), and "the buyer was unhappy" isn't among them. Nothing in this file
// looks at the rating when deciding what to hide, how to order the queue or what to count.
import { z } from "zod";

export const REVIEW_CODES = ["PERSONAL_INFORMATION", "ABUSIVE_OR_OBSCENE", "DISCRIMINATORY", "FALSE_OR_MISLEADING", "SUSPECTED_FAKE", "UNRELATED"] as const;
export type ReviewCode = (typeof REVIEW_CODES)[number];
export type ReviewStatus = "PENDING" | "PUBLISHED" | "REJECTED" | "REMOVED";

export const CODE_LABEL: Record<ReviewCode, string> = {
  PERSONAL_INFORMATION: "Personal information",
  ABUSIVE_OR_OBSCENE: "Abusive or obscene",
  DISCRIMINATORY: "Discriminatory",
  FALSE_OR_MISLEADING: "Clearly false or misleading",
  SUSPECTED_FAKE: "Suspected fake",
  UNRELATED: "Unrelated to the item or service",
};

/** What the writer is told when their review is turned down. Says the reason and nothing about the rating. */
export const CODE_BUYER_TEXT: Record<ReviewCode, string> = {
  PERSONAL_INFORMATION: "It included personal information, such as a phone number, an address or someone's full name.",
  ABUSIVE_OR_OBSCENE: "It included abusive or obscene language.",
  DISCRIMINATORY: "It included language that targets people for who they are.",
  FALSE_OR_MISLEADING: "It said something that is clearly false or misleading.",
  SUSPECTED_FAKE: "We think it wasn't written from your own experience of this order.",
  UNRELATED: "It wasn't about this item or service.",
};

export const isReviewCode = (v: unknown): v is ReviewCode => typeof v === "string" && (REVIEW_CODES as readonly string[]).includes(v);

export const TITLE_MAX = 100;
export const BODY = { min: 10, max: 2000 } as const;
export const REPLY_MAX = 1000;
export const NOTE_MAX = 1000;
export const PAGE_SIZE = 10;

/** 10 reviews per person in a day. */
export const REVIEW_LIMIT = { max: 10, windowMs: 24 * 60 * 60 * 1000 } as const;
export const reviewRateKey = (userId: string): string => "mkt-review:" + userId;

export const BUYER_REVIEWS_PATH = "/account/market-reviews";
export const buyerReviewPath = (lineId: string): string => BUYER_REVIEWS_PATH + "?line=" + encodeURIComponent(lineId);
export const SELLER_REVIEWS_PATH = "/account/seller/reviews";
export const ADMIN_REVIEWS_PATH = "/admin/market/reviews";

/** The notice kind saved for the email, and the type of the notice on the site. Once per order line. */
export const REVIEW_REQUEST_KIND = "BUYER_REVIEW_REQUEST";
export const REVIEW_REQUEST_TYPE = "MARKET_REVIEW_REQUEST";

// ---- Text ------------------------------------------------------------------------------

const SCHEME = /\b(?:https?|ftps?|sftp|file)\s*:/i;
const ODD_SCHEME = /\b(?:mailto|javascript|data|vbscript)\s*:\S/i;
const WWW = /\bwww\s*\./i;
const SPELLED_OUT = /\b(?:dot|d0t)\s*(?:com|net|org|io|co|info|biz|me|xyz|app|shop|ru|uk|ca)\b/i;
const SLASHES = /\/\/\S/;
const IPV4 = /(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![\d])/;

// Words that are also a top-level domain. Written "Shop" or "Live" straight after a full stop, they are a sentence with the space missing.
const WORD_TLDS = new Set(("info shop store online site link top club live page blog tech cloud space today news world life one work fun win bid party review trade date cam bar rest click download stream email agency digital services support solutions company network zone systems media group name pro").split(" "));
const OTHER_TLDS = new Set("com net org edu gov mil int biz mobi asia io app dev xyz ly gl vip icu buzz cyou sbs ltd xin loan men science website".split(" "));
const COUNTRY_TLDS = new Set(("ac ad ae af ag ai al am ao aq ar as at au aw ax az ba bb bd be bf bg bh bi bj bm bn bo br bs bt bw by bz ca cc cd cf cg ch ci ck cl cm cn co cr cu cv cw cx cy cz de dj dk dm do dz ec ee eg er es et eu fi fj fk fm fo fr ga gd ge gf gg gh gi gl gm gn gp gq gr gs gt gu gw gy hk hm hn hr ht hu id ie il im in io iq ir is it je jm jo jp ke kg kh ki km kn kp kr kw ky kz la lb lc li lk lr ls lt lu lv ly ma mc md me mg mh mk ml mm mn mo mp mq mr ms mt mu mv mw mx my mz na nc ne nf ng ni nl no np nr nu nz om pa pe pf pg ph pk pl pm pn pr ps pt pw py qa re ro rs ru rw sa sb sc sd se sg sh si sk sl sm sn so sr ss st su sv sx sy sz tc td tf tg th tj tk tl tm tn to tr tt tv tw tz ua ug uk us uy uz va vc ve vg vi vn vu wf ws ye yt za zm zw").split(" "));
// Country codes that are everyday words. "evil.me now" gets through, "Loved it.It was great" does too; at the very end of a review they count as a link.
const WORD_COUNTRY = new Set("am as at be by do id in is it la ma me my no pa re so to us".split(" "));
const isTld = (t: string) => WORD_TLDS.has(t) || OTHER_TLDS.has(t) || COUNTRY_TLDS.has(t);

// A name, its dots, and a last part of letters: "shop.example.com", "t.me", "evil.co.nz".
const DOTTED = /(?<![a-z0-9-])([a-z0-9][a-z0-9-]*(?:\.[a-z0-9][a-z0-9-]*)*)\.([a-z]{2,})(?![a-z0-9-])/gi;
const ZERO_WIDTH = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180e\u200b-\u200f\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0]/g;
const TAG = /<\s*[a-z/!?]/i;

/** The text as a browser or a person would read it: full-width characters made plain, hidden characters gone, "[.]" and "(dot)" turned into dots. */
function unmask(raw: string): string {
  return raw
    .normalize("NFKC")
    .replace(ZERO_WIDTH, "")
    .replace(/[\u3002\u2024\u2027\ufe52\uff0e\uff61]/g, ".")
    .replace(/\s*[[({<]\s*(?:\.|dot|d0t)\s*[\])}>]\s*/gi, ".")
    .replace(/\bh(?:xx|tt|\*\*|--)ps?\b/gi, "http")
    .replace(/([a-z0-9-])[ \t]{1,3}\.(?=[a-z]{2,}\b)/gi, "$1.");
}

/** A dotted word is a web address unless it is plainly two sentences run together: "Great product.Info was clear". */
function dottedIsLink(text: string): boolean {
  for (const m of text.matchAll(DOTTED)) {
    const left = m[1];
    const tld = m[2];
    const low = tld.toLowerCase();
    const rest = text.slice((m.index ?? 0) + m[0].length);
    const next = rest[0] ?? "";
    if (next === "/" || (next === ":" && /^:\d/.test(rest)) || ((next === "?" || next === "#") && /^[?#]\S/.test(rest))) return true;
    const capitalised = /^[A-Z][a-z]+$/.test(tld);
    if (capitalised) {
      if (WORD_TLDS.has(low) || WORD_COUNTRY.has(low) || !isTld(low)) continue;
      return true;
    }
    if (!isTld(low)) {
      if (left.includes(".")) return true;
      continue;
    }
    if (WORD_COUNTRY.has(low) && !/^[\s.,!?;:)\]'"]*$/.test(rest)) continue;
    return true;
  }
  return false;
}

// Everything but tab and new line.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;

/** True for anything that would be a link, however it is written. Reviews are plain words. */
export function hasLink(raw: string): boolean {
  const text = unmask(raw);
  return SCHEME.test(text) || ODD_SCHEME.test(text) || WWW.test(text) || SPELLED_OUT.test(text) || SLASHES.test(text) || IPV4.test(text) || dottedIsLink(text);
}

export type TextCheck = { ok: true; text: string } | { ok: false; message: string };

/** Plain text only: no links, no tags, no hidden characters. Trimmed, with line breaks kept and blank runs squeezed. */
export function checkPlainText(raw: unknown, what: string, limits: { min: number; max: number }): TextCheck {
  if (typeof raw !== "string") return { ok: false, message: "Add the " + what + "." };
  const text = raw.replace(/\r\n?/g, "\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (CONTROL.test(text)) return { ok: false, message: "The " + what + " has characters we can't show. Retype it as plain text." };
  if (text.length < limits.min) return { ok: false, message: limits.min <= 1 ? "Add the " + what + "." : "Write a little more. The " + what + " needs at least " + limits.min + " characters." };
  if (text.length > limits.max) return { ok: false, message: "Keep the " + what + " to " + limits.max + " characters or fewer." };
  if (TAG.test(text)) return { ok: false, message: "The " + what + " can't have tags or code in it. Plain words only." };
  if (hasLink(text)) return { ok: false, message: "Links and web addresses aren't allowed in the " + what + ". Describe it in words instead." };
  return { ok: true, text };
}

export type ReviewInput = { rating: number; title: string | null; body: string };
export type Parsed<T> = { ok: true; value: T } | { ok: false; message: string };

const ratingSchema = z.number({ message: "Choose a star rating." }).int("Choose a star rating.").min(1, "Choose a star rating.").max(5, "Choose a star rating.");

/** A new review: a rating and some words, with an optional short title. Nothing else is accepted. */
export function parseReviewInput(raw: unknown): Parsed<ReviewInput> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { ok: false, message: "Please check the form." };
  const o = raw as Record<string, unknown>;
  const extra = Object.keys(o).filter((k) => !["rating", "title", "body", "lineId"].includes(k));
  if (extra.length > 0) return { ok: false, message: "Please check the form." };
  const rating = ratingSchema.safeParse(o.rating);
  if (!rating.success) return { ok: false, message: rating.error.issues[0]?.message ?? "Choose a star rating." };
  const body = checkPlainText(o.body, "review", BODY);
  if (!body.ok) return body;
  let title: string | null = null;
  if (o.title !== undefined && o.title !== null && String(o.title).trim() !== "") {
    const t = checkPlainText(o.title, "title", { min: 1, max: TITLE_MAX });
    if (!t.ok) return t;
    title = t.text.replace(/\s*\n\s*/g, " ");
  }
  return { ok: true, value: { rating: rating.data, title, body: body.text } };
}

/** An edit changes the same three things. */
export const parseReviewEdit = parseReviewInput;

export function parseReply(raw: unknown): Parsed<{ body: string }> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { ok: false, message: "Please check the form." };
  const o = raw as Record<string, unknown>;
  if (Object.keys(o).some((k) => k !== "body")) return { ok: false, message: "Please check the form." };
  const body = checkPlainText(o.body, "reply", { min: 2, max: REPLY_MAX });
  return body.ok ? { ok: true, value: { body: body.text } } : body;
}

export function parseSellerReport(raw: unknown): Parsed<{ reason: ReviewCode; note: string | null }> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { ok: false, message: "Please check the form." };
  const o = raw as Record<string, unknown>;
  if (Object.keys(o).some((k) => !["reason", "note"].includes(k))) return { ok: false, message: "Please check the form." };
  if (!isReviewCode(o.reason)) return { ok: false, message: "Choose the reason that fits best." };
  let note: string | null = null;
  if (typeof o.note === "string" && o.note.trim() !== "") {
    if (o.note.trim().length > NOTE_MAX) return { ok: false, message: "Keep the note to " + NOTE_MAX + " characters or fewer." };
    note = o.note.replace(/\r\n?/g, "\n").trim();
  }
  return { ok: true, value: { reason: o.reason, note } };
}

export interface ModerationInput {
  target: "review" | "reply" | "report";
  action: "approve" | "reject" | "remove" | "dismiss";
  code: ReviewCode | null;
  note: string | null;
  /** For approving or turning down a review: the version of the review the admin read (the queue item's `version`). */
  version?: string | null;
}

/** An admin's decision. Approving and dismissing take no code. Turning something down or taking it down needs one of the six. */
export function parseModeration(raw: unknown): Parsed<ModerationInput> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { ok: false, message: "Please check the form." };
  const o = raw as Record<string, unknown>;
  if (Object.keys(o).some((k) => !["target", "action", "code", "note", "version"].includes(k))) return { ok: false, message: "Please check the form." };
  if (o.target !== "review" && o.target !== "reply" && o.target !== "report") return { ok: false, message: "Choose what to act on." };
  if (o.action !== "approve" && o.action !== "reject" && o.action !== "remove" && o.action !== "dismiss") return { ok: false, message: "Choose what to do." };
  const allowed = { review: ["approve", "reject", "remove"], reply: ["approve", "reject", "remove"], report: ["dismiss", "remove"] }[o.target];
  if (!allowed.includes(o.action)) return { ok: false, message: "That can't be done here." };
  const needsCode = o.action === "reject" || o.action === "remove";
  let code: ReviewCode | null = null;
  if (needsCode) {
    if (!isReviewCode(o.code)) return { ok: false, message: "Choose one of the reasons. A review can't be turned down without one." };
    code = o.code;
  } else if (o.code !== undefined && o.code !== null) {
    return { ok: false, message: "A reason is only for turning something down." };
  }
  let note: string | null = null;
  if (typeof o.note === "string" && o.note.trim() !== "") {
    if (o.note.trim().length > NOTE_MAX) return { ok: false, message: "Keep the note to " + NOTE_MAX + " characters or fewer." };
    note = o.note.replace(/\r\n?/g, "\n").trim();
  }
  if (o.action === "dismiss" && note === null) return { ok: false, message: "Write why you're closing the report." };
  const readsText = o.target === "review" && (o.action === "approve" || o.action === "reject");
  let version: string | null = null;
  if (readsText) {
    if (typeof o.version !== "string" || Number.isNaN(new Date(o.version).getTime())) return { ok: false, message: "Reload the page so you're deciding on the latest text." };
    version = o.version;
  } else if (o.version !== undefined && o.version !== null) {
    return { ok: false, message: "Please check the form." };
  }
  return { ok: true, value: { target: o.target, action: o.action, code, note, version } };
}

// ---- Who wrote it ---------------------------------------------------------------------------

const NAME_WORD = /^[\p{L}\p{M}][\p{L}\p{M}'’-]*$/u;
export const ANONYMOUS_LABEL = "A buyer";

/** First name and last initial, such as "Jane S.". Anything that doesn't look like a name, such as an email address, gives "A buyer". */
export function authorLabel(name: string | null | undefined): string {
  const words = (name ?? "").trim().split(/\s+/).filter(Boolean);
  const first = words[0];
  if (!first || !NAME_WORD.test(first) || first.length > 40) return ANONYMOUS_LABEL;
  const shown = Array.from(first)[0].toLocaleUpperCase() + first.slice(Array.from(first)[0].length);
  const last = words.length > 1 ? words[words.length - 1] : "";
  if (!last || !NAME_WORD.test(last)) return shown;
  return shown + " " + Array.from(last)[0].toLocaleUpperCase() + ".";
}

// ---- Who may review and until when ---------------------------------------------------------------

export interface LineFacts {
  listingType: "GOODS_PHYSICAL" | "GOODS_DIGITAL" | "SERVICE";
  /** The order took the buyer's payment. */
  orderPaidAt: Date | null;
  partStatus: string;
  deliveredAt: Date | null;
  bookingStatus: string | null;
  bookingCompletedAt: Date | null;
  bookingEndAt: Date | null;
}

export type NotYet = "not_paid" | "not_delivered" | "not_completed" | "never_delivered";

const GOODS_DONE = ["DELIVERED", "COMPLETED", "REFUNDED"];
const DAY_MS = 86_400_000;
export const addDays = (from: Date, days: number): Date => new Date(from.getTime() + days * DAY_MS);

/**
 * When this line became reviewable, or why it isn't. A goods line is reviewable once it was delivered, and a refund after
 * that changes nothing. A refunded line that was never delivered has nothing to review. A service is reviewable once the
 * booking is completed (M4c), which also means the balance was paid.
 */
export function reviewOpensAt(f: LineFacts): { ok: true; at: Date } | { ok: false; reason: NotYet } {
  if (!f.orderPaidAt) return { ok: false, reason: "not_paid" };
  if (f.listingType === "SERVICE") {
    if (f.bookingStatus !== "COMPLETED") return { ok: false, reason: "not_completed" };
    const at = f.bookingCompletedAt ?? f.bookingEndAt;
    return at ? { ok: true, at } : { ok: false, reason: "not_completed" };
  }
  if (f.partStatus === "REFUNDED" && !f.deliveredAt) return { ok: false, reason: "never_delivered" };
  if (!GOODS_DONE.includes(f.partStatus) || !f.deliveredAt) return { ok: false, reason: "not_delivered" };
  return { ok: true, at: f.deliveredAt };
}

export type Eligibility = { ok: true; opensAt: Date; closesAt: Date } | { ok: false; code: NotYet | "window_closed"; message: string };

const NOT_YET_TEXT: Record<NotYet, string> = {
  not_paid: "This order isn't paid, so there's nothing to review.",
  not_delivered: "You can write a review once your order has been delivered.",
  never_delivered: "This order was refunded before it was delivered, so there's nothing to review.",
  not_completed: "You can write a review once the work is done and the booking is complete.",
};

export function checkEligibility(f: LineFacts, windowDays: number, now: Date): Eligibility {
  const opens = reviewOpensAt(f);
  if (!opens.ok) return { ok: false, code: opens.reason, message: NOT_YET_TEXT[opens.reason] };
  const closesAt = addDays(opens.at, windowDays);
  if (now > closesAt) return { ok: false, code: "window_closed", message: "The time to review this has passed. Reviews can be written for " + windowDays + (windowDays === 1 ? " day" : " days") + " after delivery or completion." };
  return { ok: true, opensAt: opens.at, closesAt };
}

/** One edit, within the edit window from when the review was first written. */
export function canEdit(r: { status: string; editedAt: Date | null; createdAt: Date }, editWindowDays: number, now: Date): { ok: true } | { ok: false; message: string } {
  if (r.status === "REMOVED") return { ok: false, message: "This review was taken down, so it can't be changed." };
  if (r.editedAt) return { ok: false, message: "You've already changed this review once." };
  if (editWindowDays <= 0) return { ok: false, message: "Reviews can't be changed after they're posted." };
  if (now > addDays(r.createdAt, editWindowDays)) return { ok: false, message: "The time to change this review has passed. You had " + editWindowDays + (editWindowDays === 1 ? " day." : " days.") };
  return { ok: true };
}

// ---- What the public sees ------------------------------------------------------------------------

/**
 * Which rows the public can read. Published only, and nothing from a simulated order unless this is the Preview site.
 * Returned as a plain where clause, so every public query uses the same one.
 */
export function publicWhere(env: { vercelEnv?: string | null }): { status: "PUBLISHED"; simulated?: false } {
  return env.vercelEnv === "preview" ? { status: "PUBLISHED" } : { status: "PUBLISHED", simulated: false };
}

export interface ReviewSummary {
  count: number;
  /** One decimal, or null when there are no reviews. Never zero for none. */
  average: number | null;
  byStar: Record<1 | 2 | 3 | 4 | 5, number>;
}

/** From the number of published reviews at each star count. */
export function summarize(counts: Partial<Record<number, number>>): ReviewSummary {
  const byStar = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 } as ReviewSummary["byStar"];
  let count = 0;
  let sum = 0;
  for (const star of [1, 2, 3, 4, 5] as const) {
    const n = Math.max(0, Math.trunc(counts[star] ?? 0));
    byStar[star] = n;
    count += n;
    sum += n * star;
  }
  return { count, average: count === 0 ? null : Math.round((sum * 10) / count) / 10, byStar };
}

/** "4.5 out of 5 from 12 reviews". The count is always there. */
export function summaryText(s: ReviewSummary): string {
  if (s.count === 0 || s.average === null) return "No reviews yet";
  return s.average.toFixed(1) + " out of 5 from " + s.count + (s.count === 1 ? " review" : " reviews");
}

export const starsText = (rating: number): string => rating + (rating === 1 ? " star out of 5" : " stars out of 5");

/** Structured data for search engines. Only when at least one review is published: an empty rating is never sent. */
export function aggregateRating(s: ReviewSummary): Record<string, unknown> | null {
  if (s.count < 1 || s.average === null) return null;
  return { "@type": "AggregateRating", ratingValue: s.average.toFixed(1), reviewCount: s.count, bestRating: "5", worstRating: "1" };
}

export function withAggregateRating(jsonLd: Record<string, unknown>, s: ReviewSummary): Record<string, unknown> {
  const rating = aggregateRating(s);
  return rating ? { ...jsonLd, aggregateRating: rating } : jsonLd;
}

// ---- The admin's view of fairness -----------------------------------------------------------------------

export interface StarRate {
  rating: 1 | 2 | 3 | 4 | 5;
  /** Reviews an admin has decided on, at any point. */
  decided: number;
  /** Of those, turned down or taken down. */
  rejected: number;
  /** Whole and tenths of a percent, or null when none were decided. */
  percent: number | null;
}

/**
 * How often each star rating was turned down, so a skew shows. `rows` count reviews an admin has acted on, by their
 * rating and where they ended up. A review that was published without a check isn't counted either way.
 */
export function rejectionByStar(rows: { rating: number; status: string; count: number }[]): StarRate[] {
  return ([1, 2, 3, 4, 5] as const).map((rating) => {
    let decided = 0;
    let rejected = 0;
    for (const r of rows) {
      if (r.rating !== rating) continue;
      decided += r.count;
      if (r.status === "REJECTED" || r.status === "REMOVED") rejected += r.count;
    }
    return { rating, decided, rejected, percent: decided === 0 ? null : Math.round((rejected * 1000) / decided) / 10 };
  });
}

// ---- The request ------------------------------------------------------------------------------------

export function requestText(o: { title: string; shop: string; service: boolean; closesOn: string }): { title: string; body: string } {
  return {
    title: "Tell other buyers how it went",
    body: "You " + (o.service ? "booked " : "bought ") + o.title + " from " + o.shop + ". If you'd like to write a review, you can do it until " + o.closesOn + ". It's your call, and it takes a minute.",
  };
}
