import { test, expect, type Page } from "@playwright/test";
import { signInAsTestAdmin, signInAsTestSuperAdmin } from "./helpers/auth";
import { closeTestDb, deleteReleaseNotesBySlug, getReleaseNoteBySlug } from "./helpers/db";

// Scoped spec: run on its own (npx playwright test tests/e2e/release-notes.spec.ts).
// The publish step makes a QA note public on the live site for the few
// seconds between publish and afterAll cleanup; global-teardown also sweeps
// any QA-titled note this run created.
const STAMP = Date.now();
const TITLE = `QA e2e release note ${STAMP}`;
const SLUG = `qa-e2e-release-note-${STAMP}`;
const OVERVIEW = `QA e2e overview ${STAMP}.`;
const BULLET = `QA e2e bullet ${STAMP}`;

let noteId = "";

test.describe.configure({ mode: "serial" });

test.afterAll(async () => {
  try {
    await deleteReleaseNotesBySlug([SLUG]);
  } finally {
    await closeTestDb();
  }
});

const banner = (page: Page) => page.getByRole("complementary", { name: "New release" });

test("admin creates a draft -> listed as Draft -> no Publish control -> publish API is 403 -> draft preview works", async ({ page }) => {
  test.setTimeout(60000);

  await signInAsTestAdmin(page);
  await page.goto("/admin/release-notes/new");

  await page.getByLabel("Title").fill(TITLE);
  await page.getByLabel("Slug").fill(SLUG);
  await page.getByLabel("Audience").selectOption("MEMBERS");
  await page.getByLabel("Overview").fill(OVERVIEW);
  await page.getByLabel("What's new").fill(`- ${BULLET}\n- second bullet`);
  await page.getByRole("button", { name: "Create Draft" }).click();

  await expect(page).toHaveURL(/\/admin\/release-notes\/(?!new$)[a-z0-9]+$/);
  noteId = page.url().split("/").pop() ?? "";
  await expect(page.getByRole("heading", { name: TITLE })).toBeVisible();
  await expect(page.getByRole("button", { name: "Publish", exact: true })).toHaveCount(0);

  const publishRes = await page.request.post(`/api/admin/release-notes/${noteId}/publish`, { data: { publish: true } });
  expect(publishRes.status()).toBe(403);
  expect((await getReleaseNoteBySlug(SLUG))?.publishedAt ?? null).toBeNull();

  await page.goto("/admin/release-notes");
  const row = page.locator("tbody tr").filter({ hasText: TITLE });
  await expect(row).toBeVisible();
  await expect(row.getByText("Draft", { exact: true })).toBeVisible();

  await page.goto(`/release-notes/${SLUG}`);
  await expect(page.getByText(/Draft preview\./)).toBeVisible();
  await expect(page.getByRole("heading", { name: TITLE })).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: BULLET })).toBeVisible();
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
});

test("signed out: the draft is not on the index and its URL is a 404", async ({ page }) => {
  expect(noteId).not.toBe("");

  await page.goto("/release-notes");
  await expect(page.getByRole("heading", { name: "Release notes", level: 1 })).toBeVisible();
  await expect(page.getByText(TITLE)).toHaveCount(0);

  const res = await page.goto(`/release-notes/${SLUG}`);
  expect(res?.status()).toBe(404);
});

test("super admin publishes -> on index -> banner on / (dismiss persists) -> no banner on release notes, admin, or print", async ({ page }) => {
  test.setTimeout(60000);
  expect(noteId).not.toBe("");

  await signInAsTestSuperAdmin(page);
  await page.goto(`/admin/release-notes/${noteId}`);
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByText("Published.", { exact: true })).toBeVisible();
  expect((await getReleaseNoteBySlug(SLUG))?.publishedAt).not.toBeNull();

  await page.goto("/release-notes");
  await expect(page.getByRole("link", { name: new RegExp(TITLE) })).toBeVisible();
  await page.goto("/release-notes?audience=members");
  await expect(page.getByRole("link", { name: new RegExp(TITLE) })).toBeVisible();
  await expect(banner(page)).toHaveCount(0);

  await page.goto("/");
  await expect(banner(page)).toBeVisible();
  await expect(banner(page).getByText("New Features Are Released")).toBeVisible();
  await expect(banner(page).getByRole("link", { name: "Read the release notes" })).toHaveAttribute("href", "/release-notes");

  await page.emulateMedia({ media: "print" });
  await expect(banner(page)).toBeHidden();
  await page.emulateMedia({ media: "screen" });
  await expect(banner(page)).toBeVisible();

  await page.goto("/admin");
  await expect(banner(page)).toHaveCount(0);

  await page.goto("/");
  await expect(banner(page)).toBeVisible();
  await banner(page).getByRole("button", { name: "Dismiss this message" }).click();
  await expect(banner(page)).toHaveCount(0);

  // Let the banner's own fetch settle after reload (it may be a browser-cache
  // hit, so wait on network idle rather than a response event).
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(banner(page)).toHaveCount(0);
});
