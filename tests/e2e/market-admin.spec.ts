import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { signInAsTestAdmin, signInAsTestMember, signInAsTestSuperAdmin } from "./helpers/auth";

// Fixer Market admin console (SP-M1b). Written for the Preview site only: it
// relies on the Preview seed (two test sellers, one published draft-labelled
// test agreement, one global terms row). It never saves, publishes or changes
// anything: every action that would write is stopped at its confirmation step.
//
// Sign-ins come from the same env vars as the other specs (TEST_ADMIN_*,
// TEST_SUPER_ADMIN_*, TEST_MEMBER_*). Optional settings:
//   TEST_MARKET_FLAG        "on" or "off" (default "off", the Preview default)
//   TEST_MARKET_SELLER_NAME seeded seller to look for (default "Preview Seller One")
// Run scoped, against a Preview URL, never production:
//   npx playwright test tests/e2e/market-admin.spec.ts
const FLAG = (process.env.TEST_MARKET_FLAG ?? "off").toLowerCase();
const SELLER_NAME = process.env.TEST_MARKET_SELLER_NAME ?? "Preview Seller One";

async function dark(page: Page) {
  await page.addInitScript(() => window.localStorage.setItem("fn_admin_theme", "dark"));
}

test.describe("market admin: access", () => {
  test("a signed-in member is turned away from every market admin page and API", async ({ page }) => {
    await signInAsTestMember(page);
    for (const path of ["/admin/market/sellers", "/admin/market/documents", "/admin/market/terms"]) {
      await page.goto(path);
      await expect(page, path).not.toHaveURL(/\/admin\/market/);
    }
    for (const path of ["/api/admin/market/sellers", "/api/admin/market/documents", "/api/admin/market/terms"]) {
      const res = await page.request.get(path);
      expect([401, 403], path).toContain(res.status());
    }
  });

  test("someone who is not signed in is sent to sign in", async ({ page }) => {
    await page.goto("/admin/market/sellers");
    await expect(page).toHaveURL(/\/signin/);
  });
});

test.describe("market admin: pages (any admin)", () => {
  test("the marketplace switch state is shown on every page", async ({ page }) => {
    await signInAsTestAdmin(page);
    for (const path of ["/admin/market/sellers", "/admin/market/documents", "/admin/market/terms"]) {
      await page.goto(path);
      const banner = page.getByTestId("market-flag-banner");
      await expect(banner, path).toBeVisible();
      await expect(banner, path).toContainText(FLAG === "on" ? "The marketplace is on" : "The marketplace is off");
    }
  });

  test("sellers list shows the seeded sellers, filters and searches", async ({ page }) => {
    await signInAsTestAdmin(page);
    await page.goto("/admin/market/sellers");
    await expect(page.getByRole("heading", { level: 1, name: "Sellers" })).toBeVisible();
    const table = page.getByRole("table");
    await expect(table.getByRole("link", { name: SELLER_NAME })).toBeVisible();
    await expect(table.getByText("Active").first()).toBeVisible();

    await page.locator("#seller-search").fill("zzz-no-such-seller");
    await expect(page.getByText("No sellers match that.")).toBeVisible();
    await expect(page).toHaveURL(/q=zzz-no-such-seller/);
    await page.getByRole("button", { name: "Clear search and filters" }).click();
    await expect(table.getByRole("link", { name: SELLER_NAME })).toBeVisible();

    await page.getByRole("button", { name: "Suspended", exact: true }).click();
    await expect(page).toHaveURL(/status=SUSPENDED/);
    await expect(page.getByRole("button", { name: "Suspended", exact: true })).toHaveAttribute("aria-pressed", "true");
  });

  test("the table scrolls sideways on a narrow screen instead of breaking the page", async ({ page }) => {
    await signInAsTestAdmin(page);
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto("/admin/market/sellers");
    await expect(page.getByRole("table").getByRole("link", { name: SELLER_NAME })).toBeVisible();
    const overflowing = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    expect(overflowing).toBe(false);
  });

  test("seller page shows terms in effect, the team without owner actions, and history", async ({ page }) => {
    await signInAsTestAdmin(page);
    await page.goto("/admin/market/sellers");
    await page.getByRole("table").getByRole("link", { name: SELLER_NAME }).click();
    await expect(page.getByRole("heading", { level: 1, name: SELLER_NAME })).toBeVisible();

    const terms = page.getByRole("region", { name: "Terms in effect now" });
    await expect(terms.getByRole("row", { name: /Take rate/ })).toContainText("15%");
    await expect(terms.getByRole("row", { name: /Take rate/ })).toContainText("Global");

    const team = page.getByRole("region", { name: "Team" });
    const ownerRow = team.getByRole("row", { name: /Owner/ });
    await expect(ownerRow).toBeVisible();
    await expect(ownerRow.getByRole("button")).toHaveCount(0);

    await expect(page.getByRole("region", { name: "History" })).toBeVisible();
  });

  test("suspending asks for a reason and can be cancelled without changing anything", async ({ page }) => {
    await signInAsTestAdmin(page);
    await page.goto("/admin/market/sellers");
    await page.getByRole("table").getByRole("link", { name: SELLER_NAME }).click();
    await page.getByRole("button", { name: "Suspend", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Suspend");
    const confirm = dialog.getByRole("button", { name: "Suspend seller" });
    await expect(confirm).toBeDisabled();
    await dialog.getByLabel("Reason").fill("Checking the form only");
    await expect(confirm).toBeEnabled();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText("Active").first()).toBeVisible();
  });

  test("agreements show the draft badge and a plain admin cannot publish", async ({ page }) => {
    await signInAsTestAdmin(page);
    await page.goto("/admin/market/documents");
    await expect(page.getByRole("heading", { level: 1, name: "Agreements" })).toBeVisible();
    const table = page.getByRole("table", { name: /Versions of the seller agreement/ });
    await expect(table.getByTestId("draft-badge").first()).toContainText("DRAFT, not counsel reviewed");
    await expect(table.getByText("Published").first()).toBeVisible();

    await table.getByRole("button", { name: "Read" }).first().click();
    await expect(page.getByLabel("Document text")).toContainText("DRAFT, not counsel reviewed");

    // A plain admin sees any draft's Publish button disabled with the reason. The seed has none,
    // so the explanation is only checked when a draft exists.
    const publish = table.getByRole("button", { name: "Publish" });
    if ((await publish.count()) > 0) {
      await expect(publish.first()).toBeDisabled();
      await expect(page.getByTestId("super-admin-note")).toContainText("Only a Super Admin");
    }
  });

  test("the server refuses a plain admin who tries to publish or add terms", async ({ page }) => {
    await signInAsTestAdmin(page);
    // Both checks happen before anything is read or written.
    const publish = await page.request.post("/api/admin/market/documents/does-not-exist/publish");
    expect(publish.status()).toBe(403);
    const terms = await page.request.post("/api/admin/market/terms", { data: {} });
    expect(terms.status()).toBe(403);
  });

  test("terms: the current version is shown, a plain admin cannot add one, and the reason is given", async ({ page }) => {
    await signInAsTestAdmin(page);
    await page.goto("/admin/market/terms");
    await expect(page.getByRole("heading", { level: 1, name: "Commercial terms" })).toBeVisible();
    await expect(page.getByRole("heading", { name: /Global terms, version \d+/ })).toBeVisible();
    const newVersion = page.getByRole("button", { name: "New version" }).first();
    await expect(newVersion).toBeDisabled();
    await expect(page.getByTestId("super-admin-note").first()).toContainText("Only a Super Admin can add a terms version");

    const table = page.getByRole("table", { name: /Versions of the Everyone terms/ });
    await expect(table.getByText("In effect")).toBeVisible();
    await table.getByRole("button", { name: "Details" }).first().click();
    await expect(page.getByText("Every setting in this version")).toBeVisible();
  });
});

test.describe("market admin: Super Admin form checks (nothing is saved)", () => {
  test("a new version starts filled in from the current one and explains that blank means inherit", async ({ page }) => {
    await signInAsTestSuperAdmin(page);
    await page.goto("/admin/market/terms?new=1&scope=GLOBAL");
    const form = page.getByRole("form", { name: "New terms version" });
    await expect(form.getByTestId("inherit-note")).toContainText("A blank box means inherit");
    await expect(form.getByLabel("Take rate")).toHaveValue("15");
    await expect(form.getByLabel("Card processing paid by")).toHaveValue("SELLER");
    await expect(form.getByLabel("Fixed fee")).toHaveValue("");

    // Global terms can't leave the take rate blank, so clearing it is refused before any request is made.
    await form.getByLabel("Payout delay").fill("");
    await form.getByLabel("Take rate").fill("");
    await form.getByRole("button", { name: "Review and save" }).click();
    await expect(form.getByRole("alert").first()).toContainText("Global terms need a take rate");
    await expect(page.getByRole("dialog")).toBeHidden();
  });

  test("a start time in the past is refused with the same message the server gives", async ({ page }) => {
    await signInAsTestSuperAdmin(page);
    await page.goto("/admin/market/terms?new=1&scope=GLOBAL");
    const form = page.getByRole("form", { name: "New terms version" });
    await form.getByLabel("At a set time").check();
    await form.getByLabel("Start date and time").fill("2020-01-01T09:00");
    await form.getByRole("button", { name: "Review and save" }).click();
    await expect(form.getByRole("alert").first()).toContainText("Terms can't start in the past.");
    await expect(page.getByRole("dialog")).toBeHidden();
  });

  test("the review step names what will end or be cancelled, and Cancel saves nothing", async ({ page }) => {
    await signInAsTestSuperAdmin(page);
    await page.goto("/admin/market/terms?new=1&scope=GLOBAL");
    const form = page.getByRole("form", { name: "New terms version" });
    await form.getByLabel("Take rate").fill("14");
    await form.getByRole("button", { name: "Review and save" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Save this terms version?");
    await expect(dialog).toContainText(/Version \d+ ends/);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();
  });

  test("every terms scope is offered, and the seeded category and listing can be picked", async ({ page }) => {
    await signInAsTestSuperAdmin(page);
    await page.goto("/admin/market/terms?new=1&scope=GLOBAL");
    const options = await page.getByLabel("Applies to").locator("option").allTextContents();
    expect(options).toEqual(["Everyone (global)", "One category", "A seller tier", "One seller", "One listing"]);
    for (const [scope, label, name] of [["CATEGORY", "Category", "Preview Home Goods"], ["PRODUCT", "Listing", "Preview Beeswax Candle"]]) {
      await page.getByLabel("Applies to").selectOption(scope);
      await page.getByLabel(label, { exact: true }).fill(name);
      await page.getByRole("button", { name: new RegExp(name) }).click();
      await expect(page.getByTestId("picked-target")).toHaveText(name);
      await expect(page.getByRole("button", { name: "Review and save" })).toBeVisible();
    }
  });

  test("a Super Admin sees Publish enabled on a draft, if one exists, with a draft warning in the confirmation", async ({ page }) => {
    await signInAsTestSuperAdmin(page);
    await page.goto("/admin/market/documents");
    const publish = page.getByRole("button", { name: "Publish" });
    test.skip((await publish.count()) === 0, "The Preview seed has no unpublished draft to publish.");
    await expect(publish.first()).toBeEnabled();
    await publish.first().click();
    await expect(page.getByRole("dialog")).toContainText("can't be edited once it's published");
    await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
  });
});

test.describe("market admin: navigation, command search, themes", () => {
  test("the Marketplace group lists the new pages and Cmd/Ctrl+K finds them", async ({ page }) => {
    await signInAsTestAdmin(page);
    await page.goto("/admin/market/sellers");
    const nav = page.getByRole("navigation", { name: "Admin workspaces" });
    const group = nav.getByRole("button", { name: "Marketplace", exact: true });
    if ((await group.getAttribute("aria-expanded")) === "false") await group.click();
    for (const href of ["/admin/market/sellers", "/admin/market/documents", "/admin/market/terms"]) {
      await expect(nav.locator(`a[href="${href}"]`)).toHaveCount(1);
    }

    await page.keyboard.press("Control+k");
    const dialog = page.getByRole("dialog", { name: "Search the admin" });
    await dialog.getByRole("combobox").fill("commercial terms");
    await expect(dialog.getByRole("option", { name: /Commercial terms/ }).first()).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/admin\/market\/terms/);
  });

  test("Cmd/Ctrl+K finds a seller by name", async ({ page }) => {
    await signInAsTestAdmin(page);
    await page.goto("/admin");
    await page.keyboard.press("Control+k");
    const dialog = page.getByRole("dialog", { name: "Search the admin" });
    await dialog.getByRole("combobox").fill(SELLER_NAME);
    await expect(dialog.getByRole("option", { name: /Seller/ }).first()).toBeVisible({ timeout: 10000 });
  });

  test("tab titles name the page", async ({ page }) => {
    await signInAsTestAdmin(page);
    await page.goto("/admin/market/documents");
    await expect(page).toHaveTitle(/Agreements/);
    await page.goto("/admin/market/terms");
    await expect(page).toHaveTitle(/Commercial terms/);
  });

  for (const mode of ["light", "dark"] as const) {
    test(`pages have no serious accessibility violations in ${mode} mode`, async ({ page }) => {
      test.setTimeout(120000);
      await signInAsTestAdmin(page);
      if (mode === "dark") await dark(page);
      for (const path of ["/admin/market/sellers", "/admin/market/documents", "/admin/market/terms"]) {
        await page.goto(path);
        await page.waitForLoadState("networkidle");
        const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).exclude("aside").analyze();
        const serious = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
        expect(serious.map((v) => `${path}: ${v.id}`), path).toEqual([]);
      }
    });
  }
});
