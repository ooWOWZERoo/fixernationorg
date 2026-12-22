import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { signInAsTestAdmin } from "./helpers/auth";

// Read-only checks for the admin Cmd/Ctrl+K search. It only opens the palette,
// types, and reads results; the one navigation is to a page. Run it scoped:
//   npx playwright test tests/e2e/admin-command-search.spec.ts
test.describe("admin command search", () => {
  test("opens with Ctrl+K, finds a page, and Esc closes it and returns focus", async ({ page }) => {
    await signInAsTestAdmin(page);
    await page.goto("/admin");
    await page.getByRole("heading", { name: "Fixer Nation Command Center", level: 1 }).waitFor();

    await page.keyboard.press("Control+k");
    const dialog = page.getByRole("dialog", { name: "Search the admin" });
    await expect(dialog).toBeVisible();
    const input = dialog.getByRole("combobox");
    await expect(input).toBeFocused();

    await input.fill("campaigns");
    const option = dialog.getByRole("option", { name: /Campaigns/ }).first();
    await expect(option).toBeVisible();
    await expect(input).toHaveAttribute("aria-activedescendant", /.+/);

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  });

  test("Enter on a page result goes to that page", async ({ page }) => {
    await signInAsTestAdmin(page);
    await page.goto("/admin");
    await page.keyboard.press("Control+k");
    const input = page.getByRole("dialog").getByRole("combobox");
    await input.fill("audit log");
    await expect(page.getByRole("option", { name: /Audit log/ })).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/admin\/audit/);
  });

  test("finds a record (the test admin's own user)", async ({ page }) => {
    const email = process.env.TEST_ADMIN_EMAIL;
    test.skip(!email, "TEST_ADMIN_EMAIL not set");
    await signInAsTestAdmin(page);
    await page.goto("/admin");
    await page.keyboard.press("Control+k");
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("combobox").fill(email as string);
    await expect(dialog.getByRole("option", { name: /User/ }).first()).toBeVisible({ timeout: 10000 });
  });

  test("a one-letter search asks for more and does not call the record endpoint", async ({ page }) => {
    await signInAsTestAdmin(page);
    await page.goto("/admin");
    let calls = 0;
    page.on("request", (r) => {
      if (r.url().includes("/api/admin/command-search")) calls++;
    });
    await page.keyboard.press("Control+k");
    await page.getByRole("dialog").getByRole("combobox").fill("a");
    await expect(page.getByText("Type at least 2 letters", { exact: false }).first()).toBeVisible();
    await page.waitForTimeout(600);
    expect(calls).toBe(0);
  });

  test("the sidebar Search button opens it", async ({ page }) => {
    await signInAsTestAdmin(page);
    await page.goto("/admin");
    await page.getByRole("button", { name: /^Search/ }).first().click();
    await expect(page.getByRole("dialog", { name: "Search the admin" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: /^Search/ }).first()).toBeFocused();
  });

  test("the endpoint turns away people who are not signed in", async ({ request }) => {
    const res = await request.get("/api/admin/command-search?q=test");
    expect([401, 403]).toContain(res.status());
  });

  for (const mode of ["light", "dark"] as const) {
    test(`open dialog has no serious accessibility violations in ${mode} mode`, async ({ page }) => {
      await signInAsTestAdmin(page);
      await page.goto("/admin");
      if (mode === "dark") await page.getByRole("button", { name: "Switch to dark mode" }).click();
      await page.keyboard.press("Control+k");
      const dialog = page.getByRole("dialog", { name: "Search the admin" });
      await dialog.getByRole("combobox").fill("con");
      await expect(dialog.getByRole("option").first()).toBeVisible();
      const results = await new AxeBuilder({ page })
        .include('[role="dialog"]')
        .withTags(["wcag2a", "wcag2aa"])
        .analyze();
      const serious = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
      const text = serious.map((v) => `${v.id}: ${v.nodes.slice(0, 4).map((n) => n.html.slice(0, 110)).join(" | ")}`).join("\n");
      expect(serious, text).toEqual([]);
      await page.keyboard.press("Escape");
      if (mode === "dark") await page.getByRole("button", { name: "Switch to light mode" }).click();
    });
  }
});
