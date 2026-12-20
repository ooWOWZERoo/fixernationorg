import Link from "next/link";
import { HOWTO_VIDEOS } from "@/lib/howto-videos";
import {
  AUDIENCE_LABELS,
  RELEASE_NOTE_AUDIENCES,
  RELEASE_NOTE_SECTIONS,
  type ReleaseNoteAudienceValue,
  type ReleaseNoteSectionKey,
} from "@/lib/release-notes";

export type ReleaseNoteFormState = {
  title: string;
  slug: string;
  summary: string;
  audience: ReleaseNoteAudienceValue;
  videoKey: string;
} & Record<ReleaseNoteSectionKey, string>;

export const EMPTY_RELEASE_NOTE_FORM: ReleaseNoteFormState = {
  title: "",
  slug: "",
  summary: "",
  audience: "EVERYONE",
  videoKey: "",
  whatsNew: "",
  whatChanged: "",
  whatWeFixed: "",
  goodToKnow: "",
  whereToFind: "",
};

export function toReleaseNotePayload(form: ReleaseNoteFormState) {
  return {
    title: form.title.trim(),
    slug: form.slug.trim(),
    summary: form.summary,
    audience: form.audience,
    videoKey: form.videoKey || null,
    whatsNew: form.whatsNew,
    whatChanged: form.whatChanged,
    whatWeFixed: form.whatWeFixed,
    goodToKnow: form.goodToKnow,
    whereToFind: form.whereToFind,
  };
}

const inputClass =
  "w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 placeholder-slate-400 focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy dark:border-slate-600 dark:text-slate-100 dark:focus:border-sky-400 dark:focus:ring-sky-400";

interface Props {
  form: ReleaseNoteFormState;
  onChange: (next: ReleaseNoteFormState) => void;
  onTitleChange?: (title: string) => void;
  slugLocked: boolean;
  disabled?: boolean;
  error: string | null;
  notice?: string | null;
  saving: boolean;
  submitLabel: string;
  savingLabel: string;
  onSubmit: (e: React.FormEvent) => void;
}

export function ReleaseNoteForm({
  form,
  onChange,
  onTitleChange,
  slugLocked,
  disabled = false,
  error,
  notice,
  saving,
  submitLabel,
  savingLabel,
  onSubmit,
}: Props) {
  const set = <K extends keyof ReleaseNoteFormState>(key: K, value: ReleaseNoteFormState[K]) =>
    onChange({ ...form, [key]: value });

  return (
    <form onSubmit={onSubmit} className="space-y-5 rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-700 dark:bg-slate-800">
      {error && <div className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">{error}</div>}
      {notice && <div className="rounded-lg bg-green-50 px-4 py-3 text-sm text-green-700 dark:bg-green-950 dark:text-green-400">{notice}</div>}

      <fieldset disabled={disabled} className="space-y-5">
        <div>
          <label className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-200" htmlFor="rn-title">Title</label>
          <input
            id="rn-title"
            type="text"
            value={form.title}
            onChange={(e) => (onTitleChange ? onTitleChange(e.target.value) : set("title", e.target.value))}
            required
            maxLength={200}
            className={inputClass}
          />
        </div>

        <div>
          <label className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-200" htmlFor="rn-slug">Slug</label>
          <input
            id="rn-slug"
            type="text"
            value={form.slug}
            onChange={(e) => set("slug", e.target.value)}
            required
            readOnly={slugLocked}
            pattern="[a-z0-9]+(-[a-z0-9]+)*"
            maxLength={120}
            className={`${inputClass} font-mono ${slugLocked ? "bg-slate-50 text-slate-500 dark:bg-slate-900 dark:text-slate-400" : ""}`}
          />
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {slugLocked
              ? "This note has been published, so its web address is fixed."
              : "Lowercase letters, numbers, and hyphens. The note will live at /release-notes/your-slug."}
          </p>
        </div>

        <div>
          <label className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-200" htmlFor="rn-audience">Audience</label>
          <select
            id="rn-audience"
            value={form.audience}
            onChange={(e) => set("audience", e.target.value as ReleaseNoteAudienceValue)}
            className={inputClass}
          >
            {RELEASE_NOTE_AUDIENCES.map((a) => (
              <option key={a} value={a}>
                {AUDIENCE_LABELS[a]}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-200" htmlFor="rn-summary">Overview</label>
          <textarea
            id="rn-summary"
            value={form.summary}
            onChange={(e) => set("summary", e.target.value)}
            rows={2}
            maxLength={2000}
            placeholder="One or two sentences shown on the release notes list."
            className={`${inputClass} resize-y`}
          />
        </div>

        <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-500 dark:bg-slate-900 dark:text-slate-400">
          Plain text. Start a line with &quot;- &quot; to make it a bullet, and leave a blank line between paragraphs.
          Empty sections are left off the page.
        </p>

        {RELEASE_NOTE_SECTIONS.map((section) => (
          <div key={section.key}>
            <label className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-200" htmlFor={`rn-${section.key}`}>
              {section.label} <span className="font-normal text-slate-500 dark:text-slate-400">(optional)</span>
            </label>
            <textarea
              id={`rn-${section.key}`}
              value={form[section.key]}
              onChange={(e) => set(section.key, e.target.value)}
              rows={4}
              maxLength={20000}
              className={`${inputClass} resize-y`}
            />
          </div>
        ))}

        <div>
          <label className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-200" htmlFor="rn-video">
            How-to video <span className="font-normal text-slate-500 dark:text-slate-400">(optional)</span>
          </label>
          <select
            id="rn-video"
            value={form.videoKey}
            onChange={(e) => set("videoKey", e.target.value)}
            className={inputClass}
          >
            <option value="">None</option>
            {Object.entries(HOWTO_VIDEOS).map(([key, video]) => (
              <option key={key} value={key}>
                {video.title}
              </option>
            ))}
          </select>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Shown as a link on the note.</p>
        </div>
      </fieldset>

      <div className="flex justify-end gap-3 border-t border-slate-100 pt-4 dark:border-slate-700">
        <Link
          href="/admin/release-notes"
          className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 no-underline hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-700"
        >
          Cancel
        </Link>
        {!disabled && (
          <button
            type="submit"
            disabled={saving}
            className="rounded-lg bg-navy px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-navy-dark disabled:opacity-50 dark:bg-sky-700 dark:hover:bg-sky-800"
          >
            {saving ? savingLabel : submitLabel}
          </button>
        )}
      </div>
    </form>
  );
}
