import { test, expect } from "@playwright/test";
import { signInAsTestAdmin } from "./helpers/auth";

// Read-only: every admin list page has a real browser-tab title. Run scoped:
//   npx playwright test tests/e2e/admin-page-titles.spec.ts

const PAGES: [string, string][] = [
  ["/admin", "Dashboard — Admin"],
  ["/admin/applications", "Applications — Admin"],
  ["/admin/blog", "Blog — Admin"],
  ["/admin/book-orders", "Book orders — Admin"],
  ["/admin/book-orders/grant", "Grant a test order — Admin"],
  ["/admin/gift-codes", "Gift codes — Admin"],
  ["/admin/groups", "Groups — Admin"],
  ["/admin/memberships", "Memberships — Admin"],
  ["/admin/products", "Products — Admin"],
  ["/admin/settings", "Settings — Admin"],
  ["/admin/users/grant-membership", "Grant a membership — Admin"],
  // These set their own title, which must still win over the default.
  ["/admin/focus-areas", "Focus Areas — Admin"],
  ["/admin/users", "Users — Admin"],
];

test("admin pages have a descriptive tab title", async ({ page }) => {
  await signInAsTestAdmin(page);
  for (const [path, title] of PAGES) {
    await page.goto(path);
    await expect(page, path).toHaveTitle(title);
  }
});

test("no admin list page is left without a title", async ({ page }) => {
  await signInAsTestAdmin(page);
  for (const path of ["/admin/audit", "/admin/team", "/admin/territories", "/admin/loyalty", "/admin/resources", "/admin/questions", "/admin/events"]) {
    await page.goto(path);
    const title = await page.title();
    expect(title, `${path} title`).toMatch(/\S+ — Admin$/);
  }
});
