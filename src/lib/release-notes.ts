import { HOWTO_VIDEOS } from "@/lib/howto-videos";

export const RELEASE_NOTE_AUDIENCES = ["MEMBERS", "ADMINS", "EVERYONE"] as const;
export type ReleaseNoteAudienceValue = (typeof RELEASE_NOTE_AUDIENCES)[number];

export const AUDIENCE_LABELS: Record<ReleaseNoteAudienceValue, string> = {
  MEMBERS: "Members",
  ADMINS: "Admins",
  EVERYONE: "Everyone",
};

export const AUDIENCE_BADGES: Record<ReleaseNoteAudienceValue, string> = {
  MEMBERS: "For members",
  ADMINS: "For admins",
  EVERYONE: "For everyone",
};

export const RELEASE_NOTE_SECTIONS = [
  { key: "whatsNew", label: "What's new" },
  { key: "whatChanged", label: "What changed" },
  { key: "whatWeFixed", label: "What we fixed" },
  { key: "goodToKnow", label: "Good to know" },
  { key: "whereToFind", label: "Where to find it" },
] as const;
export type ReleaseNoteSectionKey = (typeof RELEASE_NOTE_SECTIONS)[number]["key"];

export function isValidVideoKey(key: string): boolean {
  return Object.prototype.hasOwnProperty.call(HOWTO_VIDEOS, key);
}

export type TextBlock = { type: "p"; text: string } | { type: "ul"; items: string[] };

// Plain-text body format: blank line between paragraphs; lines starting with
// "- " or "* " become bullets. Output is rendered as escaped React text only.
export function parsePlainText(text: string | null | undefined): TextBlock[] {
  if (!text) return [];
  const blocks: TextBlock[] = [];
  let para: string[] = [];
  let list: string[] = [];
  const flushPara = () => {
    if (para.length) blocks.push({ type: "p", text: para.join(" ") });
    para = [];
  };
  const flushList = () => {
    if (list.length) blocks.push({ type: "ul", items: list });
    list = [];
  };
  for (const raw of text.replace(/\r\n/g, "\n").split("\n")) {
    const line = raw.trim();
    if (!line) {
      flushPara();
      flushList();
      continue;
    }
    const bullet = /^[-*]\s+(.*)$/.exec(line);
    if (bullet) {
      flushPara();
      list.push(bullet[1]);
    } else {
      flushList();
      para.push(line);
    }
  }
  flushPara();
  flushList();
  return blocks;
}

// Dates are formatted in UTC so server and client render identical strings.
export function formatNoteDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
}

export function formatNoteMonth(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { year: "numeric", month: "long", timeZone: "UTC" });
}

export const toReleaseNoteSlug = (title: string) =>
  title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 120);
