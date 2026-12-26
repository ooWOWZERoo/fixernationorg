import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { signInAsTestAdmin, signInAsTestMember, signInAsTestSuperAdmin } from "./helpers/auth";

// Fixer Market case console (SP-M5c). Preview only, never production.
// AUTHORED, NOT RUN: it needs a Preview URL.
//
// Run market-cases.spec.ts first. It leaves one case on the preview candle with our team, and this
// spec decides that one. All case policies have to be saved, protection.shortfallPayer included.
// Set TEST_MARKET_CASE_ADMIN=on once that's true. The run refunds one simulated payment, and the
// test buyer and test seller each get an email or two.
// Run scoped:
//   npx playwright test tests/e2e/market-case-admin.spec.ts
const ON = (process.env.TEST_MARKET_CASE_ADMIN ?? "off").toLowerCase() === "on";

async function expectNoSeriousViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).include("main").analyze();
  expect(violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => page.url() + ": " + v.id)).toEqual([]);
}

test("the console is closed to everybody but admins", async ({ page }) => {
  const url = "/api/admin/market/cases";
  expect((await page.request.get(url)).ok()).toBe(false);
  await signInAsTestMember(page);
  expect((await page.request.get(url)).ok()).toBe(false);
  for (const path of ["/recommend", "/approve", "/notes"]) expect((await page.request.post(url + "/not-a-case" + path, { data: {} })).ok(), path).toBe(false);
  await page.goto("/admin/market/cases");
  await expect(page.getByRole("heading", { level: 1, name: "Buyer cases" })).toHaveCount(0);
});

test("an admin can filter the queue", async ({ page }) => {
  await signInAsTestAdmin(page);
  await page.goto("/admin/market/cases");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Buyer cases");
  await page.getByLabel("Seller's answer").selectOption("overdue");
  await expect(page).toHaveURL(/deadline=overdue/);
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(page).not.toHaveURL(/deadline=/);
  await expectNoSeriousViolations(page);
  expect((await page.request.get("/api/admin/market/cases/not-a-case")).status()).toBe(404);
});

test.describe("deciding one", () => {
  test.skip(!ON, "Run market-cases.spec.ts in Preview and save every case policy, then set TEST_MARKET_CASE_ADMIN=on.");
  test.describe.configure({ mode: "serial" });
  let caseUrl = "";
  let decisionId = "";

  test("an admin recommends a refund and can't approve it", async ({ page }) => {
    await signInAsTestAdmin(page);
    await page.goto("/admin/market/cases?status=ESCALATED");
    await page.getByRole("link", { name: /Preview Beeswax Candle/ }).first().click();
    await expect(page).toHaveURL(/\/admin\/market\/cases\/[^/?]+$/);
    caseUrl = new URL(page.url()).pathname;
    await page.getByTestId("admin-note").fill("E2E note, for admins only.");
    await page.getByRole("button", { name: "Add note" }).click();
    await expect(page.getByTestId("admin-case-messages")).toContainText("E2E note, for admins only.");
    const form = page.getByTestId("recommend-form");
    await form.getByRole("radio", { name: /Full refund/ }).check();
    await form.getByTestId("decision-reason").fill("E2E: the candle arrived cracked.");
    await form.getByRole("button", { name: "Save recommendation" }).click();
    await expect(page.getByTestId("decision").first()).toContainText("Waiting for approval");
    await expect(page.getByRole("button", { name: "See who pays" })).toHaveCount(0);
    const found = await (await page.request.get("/api" + caseUrl)).json();
    decisionId = found.case.decisions[0].id;
    const refused = await page.request.post("/api" + caseUrl + "/approve", { data: { action: "confirm", decisionId, waiverReason: null, expectedCents: 1, expectedPlatformCents: 0, expectedCardFeeCents: 0 } });
    expect(refused.status()).toBe(403);
    await expectNoSeriousViolations(page);
  });

  test("a Super Admin sees who pays, approves, and can't do it twice", async ({ page }) => {
    await signInAsTestSuperAdmin(page);
    await page.goto(caseUrl);
    await page.getByRole("button", { name: "See who pays" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByTestId("who-pays")).toContainText("Fixer Nation covers");
    await expectNoSeriousViolations(page);
    await dialog.getByRole("button", { name: /^Approve and refund/ }).click();
    await expect(page.getByTestId("admin-case-summary")).toContainText("Settled");
    await expect(page.getByTestId("decision").first()).toContainText("Carried out");
    const again = await page.request.post("/api" + caseUrl + "/approve", { data: { action: "confirm", decisionId, waiverReason: null, expectedCents: 1, expectedPlatformCents: 0, expectedCardFeeCents: 0 } });
    expect(again.status()).toBe(409);
  });

  test("the buyer sees the outcome and the reason, and no admin note", async ({ page }) => {
    await signInAsTestMember(page);
    await page.goto("/account/market-cases/" + caseUrl.split("/").pop());
    await expect(page.getByTestId("case-resolution")).toContainText("E2E: the candle arrived cracked.");
    await expect(page.locator("main")).not.toContainText("E2E note, for admins only.");
    await expectNoSeriousViolations(page);
  });
});
