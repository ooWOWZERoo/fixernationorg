import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { signInAsTestAdmin, signInAsTestMember } from "./helpers/auth";

// Launch gate, launch drills and the check history (SP-M5h). Written for the Preview site only.
// It signs nothing and records nothing: those rows can never be deleted. Saving is only tried with
// answers made up by the test, or with requests the server has to refuse.
// Run scoped, against a Preview URL, never production:
//   npx playwright test tests/e2e/market-launch-gate.spec.ts
const PAGES = [
  ["/admin/market/launch-gate", "Launch gate"],
  ["/admin/market/drills", "Launch drills"],
] as const;

test("the site header has no Fixer Market link while its switch is off", async ({ page }) => {
  const settings = await (await page.request.get("/api/public/site-settings")).json();
  test.skip(settings.marketLink === true, "The header link is on here.");
  await page.goto("/");
  await expect(page.getByRole("navigation").first()).toBeVisible();
  await expect(page.locator("header").getByRole("link", { name: "Fixer Market" })).toHaveCount(0);
  expect(await (await page.request.get("/sitemap.xml")).text()).not.toContain("/market");
});

test("a member can't open the pages or use their APIs", async ({ page }) => {
  await signInAsTestMember(page);
  for (const [path] of PAGES) {
    await page.goto(path);
    await expect(page).not.toHaveURL(/\/admin\/market/);
  }
  for (const path of ["launch-gate", "drills", "reconcile-runs"]) expect([401, 403]).toContain((await page.request.get("/api/admin/market/" + path)).status());
  expect([401, 403]).toContain((await page.request.post("/api/admin/market/launch-gate/sign", { data: { item: 1, action: "sign", evidence: "not allowed" } })).status());
  expect([401, 403]).toContain((await page.request.post("/api/admin/market/drills", { data: {} })).status());
});

test("the gate shows six items and says that Preview is practice", async ({ page }) => {
  await signInAsTestAdmin(page);
  await page.goto("/admin/market/launch-gate");
  await expect(page.getByTestId("gate-summary")).toContainText(/\d of 6 signed/);
  await expect(page.getByTestId("gate-summary")).toContainText("Signing here is practice");
  for (const n of [1, 2, 3, 4, 5, 6]) await expect(page.getByTestId("gate-" + n)).toBeVisible();
  await expect(page.getByTestId("gate-3")).toContainText("This only counts on the production site.");
});

test("only a Super Admin can sign, take back or run a day", async ({ page }) => {
  await signInAsTestAdmin(page);
  await page.goto("/admin/market/ledger?tab=reconcile");
  const isSuper = await page.getByRole("button", { name: "Run for a day" }).isEnabled();
  test.skip(isSuper, "This needs an ordinary admin account.");
  await expect(page.getByTestId("check-history")).toBeVisible();
  for (const action of ["sign", "withdraw"]) expect((await page.request.post("/api/admin/market/launch-gate/sign", { data: { item: 1, action, evidence: "should be refused" } })).status()).toBe(403);
  expect((await page.request.post("/api/admin/market/reconcile-runs", { data: { day: "2026-12-01" } })).status()).toBe(403);
  await page.goto("/admin/market/launch-gate");
  await expect(page.getByTestId("gate-1")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Sign item/ })).toHaveCount(0);
});

test("recording a drill sends what was typed, and the server refuses a pass without an order", async ({ page }) => {
  await signInAsTestAdmin(page);
  const refused = await page.request.post("/api/admin/market/drills", { data: { drill: "D1", result: "PASS", notes: "no order given" } });
  expect(refused.status()).toBe(400);

  let sent: unknown = null;
  await page.route("**/api/admin/market/drills", (route) => {
    if (route.request().method() !== "POST") return route.fulfill({ json: { runs: [] } });
    sent = route.request().postDataJSON();
    return route.fulfill({ status: 201, json: { runs: [] } });
  });
  await page.goto("/admin/market/drills");
  await expect(page.getByTestId("drill-summary")).toContainText("0 of 12 passed");
  await page.getByRole("button", { name: "Record a result for D7" }).click();
  await page.getByLabel("Result", { exact: true }).selectOption("FAIL");
  await page.getByLabel("Notes").fill("The hold stayed on.");
  await page.getByRole("button", { name: "Save result" }).click();
  await expect(page.getByText("D7 is saved.")).toBeVisible();
  expect(sent).toEqual({ drill: "D7", result: "FAIL", orderRef: null, notes: "The hold stayed on." });
});

for (const theme of ["light", "dark"]) {
  test(`no accessibility problems in ${theme} mode`, async ({ page }) => {
    if (theme === "dark") await page.addInitScript(() => window.localStorage.setItem("fn_admin_theme", "dark"));
    await signInAsTestAdmin(page);
    for (const [path, name] of PAGES) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
      await expect(page.getByText("Loading...")).toHaveCount(0);
      expect((await new AxeBuilder({ page }).include("main").analyze()).violations, path).toEqual([]);
    }
  });
}
