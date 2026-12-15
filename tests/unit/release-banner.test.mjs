// Run: node --test tests/unit/release-banner.test.mjs
// (Node 22.18+/24 strips the TypeScript types in src/lib/release-banner.ts natively.)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  shouldShowReleaseBanner,
  isReleaseNotesPath,
  RELEASE_BANNER_WINDOW_DAYS,
} from "../../src/lib/release-banner.ts";

const DAY = 24 * 60 * 60 * 1000;
const published = new Date("2026-12-01T12:00:00.000Z");
const note = { id: "note_1", slug: "x", publishedAt: published.toISOString() };
const at = (ms) => new Date(published.getTime() + ms);

test("window is 30 days", () => {
  assert.equal(RELEASE_BANNER_WINDOW_DAYS, 30);
});

test("shows a freshly published note", () => {
  assert.equal(shouldShowReleaseBanner(note, null, at(0)), true);
  assert.equal(shouldShowReleaseBanner(note, null, at(DAY)), true);
});

test("shows at exactly 30 days, hides 1 ms after", () => {
  assert.equal(shouldShowReleaseBanner(note, null, at(30 * DAY)), true);
  assert.equal(shouldShowReleaseBanner(note, null, at(30 * DAY + 1)), false);
  assert.equal(shouldShowReleaseBanner(note, null, at(45 * DAY)), false);
});

test("a publishedAt slightly ahead of the client clock still shows", () => {
  assert.equal(shouldShowReleaseBanner(note, null, at(-60 * 1000)), true);
});

test("hidden once this note id was dismissed; a newer note shows again", () => {
  assert.equal(shouldShowReleaseBanner(note, "note_1", at(DAY)), false);
  assert.equal(shouldShowReleaseBanner(note, "note_0", at(DAY)), true);
});

test("no note, draft, or bad date never shows", () => {
  assert.equal(shouldShowReleaseBanner(null, null, at(0)), false);
  assert.equal(shouldShowReleaseBanner(undefined, null, at(0)), false);
  assert.equal(shouldShowReleaseBanner({ ...note, publishedAt: null }, null, at(0)), false);
  assert.equal(shouldShowReleaseBanner({ ...note, publishedAt: "not-a-date" }, null, at(0)), false);
});

test("release-notes paths are detected", () => {
  assert.equal(isReleaseNotesPath("/release-notes"), true);
  assert.equal(isReleaseNotesPath("/release-notes/[slug]"), true);
  assert.equal(isReleaseNotesPath("/"), false);
  assert.equal(isReleaseNotesPath("/release-notes-old"), false);
  assert.equal(isReleaseNotesPath("/blog"), false);
});
