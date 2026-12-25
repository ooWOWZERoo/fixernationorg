import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { signInAsTestAdmin, signInAsTestMember, signInAsTestSeller } from "./helpers/auth";

// Fixer Market listing reports and credential badges (SP-M5f). Preview only, never production.
// AUTHORED, NOT RUN: it needs a Preview URL, the seeded test sellers and at least one live
// listing from a test seller (market-moderation.spec.ts leaves one).
//
// This spec WRITES to the Preview test database and sends nothing to a real person (email is
// simulated in Preview). It files at most a few reports. It doesn't verify a credential, because
// that needs the policy under Marketplace, Policy to be set first (badges.types and
// badges.expiryRule, Super Admin only), which the owner does by hand.
// Run scoped: npx playwright test tests/e2e/market-trust.spec.ts
test.describe("trust: access", () => {
  test("someone signed out is sent to sign in for the admin pages, and the report API says sign in", async ({ page }) => {
    for (const path of ["/admin/market/reports", "/admin/market/credentials", "/account/seller/credentials"]) {
      await page.goto(path);
      await expect(page, path).toHaveURL(/\/signin/);
    }
    expect((await page.request.post("/api/market/listings/anything/report", { data: { reason: "UNSAFE" } })).status()).toBe(401);
  });

  test("a member can't reach the admin pages or APIs", async ({ page }) => {
    await signInAsTestMember(page);
    for (const path of ["/admin/market/reports", "/admin/market/credentials"]) {
      await page.goto(path);
      await expect(page, path).not.toHaveURL(/\/admin\/market/);
    }
    for (const path of ["/api/admin/market/reports", "/api/admin/market/credentials"]) expect([401, 403], path).toContain((await page.request.get(path)).status());
    expect([401, 403]).toContain((await page.request.post("/api/admin/market/reports/anything", { data: { action: "dismiss", resolution: "no" } })).status());
    expect([401, 403]).toContain((await page.request.post("/api/admin/market/credentials/anything/verify", { data: { action: "reject", note: "no" } })).status());
    expect([401, 403]).toContain((await page.request.post("/api/admin/market/credentials/sweep")).status());
  });

  test("a seller can't use the admin APIs, and a made-up credential can't be sent for another seller", async ({ page }) => {
    await signInAsTestSeller(page);
    expect([401, 403]).toContain((await page.request.get("/api/admin/market/reports")).status());
    expect([401, 403]).toContain((await page.request.post("/api/admin/market/credentials/anything/verify", { data: { action: "reject", note: "no" } })).status());
    const other = await page.request.get("/api/market/seller/credentials?sellerId=not-a-real-seller");
    expect([403, 404]).toContain(other.status());
  });
});

test.describe("report this listing", () => {
  test("a signed-in member can report a listing, gets a thank-you, and can't report it twice", async ({ page }) => {
    await signInAsTestMember(page);
    await page.goto("/market");
    const first = page.locator("a[href^='/market/l/']").first();
    await expect(first).toBeVisible();
    await first.click();
    await page.getByTestId("report-open").click();
    const form = page.getByTestId("report-form");
    await expect(form).toBeVisible();
    // A reason is needed.
    await form.getByRole("button", { name: "Send report" }).click();
    await expect(form.getByRole("alert")).toContainText(/reason/i);
    await form.getByLabel("It could hurt someone").check();
    await form.getByRole("textbox").fill("E2E report, safe to dismiss");
    await form.getByRole("button", { name: "Send report" }).click();
    await expect(page.getByTestId("report-thanks")).toContainText(/Thanks/);
    // Again, from the same account: told it's already in.
    const slug = new URL(page.url()).pathname.split("/").pop() as string;
    const again = await page.request.post("/api/market/listings/" + encodeURIComponent(slug) + "/report", { data: { reason: "MISLEADING" } });
    expect(again.status()).toBe(409);
  });

  test("a signed-out visitor is offered a sign-in instead of the form", async ({ page }) => {
    await page.goto("/market");
    await page.locator("a[href^='/market/l/']").first().click();
    await expect(page.getByTestId("report-open")).toHaveCount(0);
    await expect(page.getByRole("link", { name: /Sign in to report/ })).toBeVisible();
  });

  test("the reason is required by the server too, and a reporter can't be named in the request", async ({ page }) => {
    await signInAsTestMember(page);
    await page.goto("/market");
    await page.locator("a[href^='/market/l/']").first().click();
    const slug = new URL(page.url()).pathname.split("/").pop() as string;
    const url = "/api/market/listings/" + encodeURIComponent(slug) + "/report";
    expect((await page.request.post(url, { data: {} })).status()).toBe(400);
    expect((await page.request.post(url, { data: { reason: "UNSAFE", reporterUserId: "someone" } })).status()).toBe(400);
    expect((await page.request.post(url, { data: { reason: "OTHER", details: "short" } })).status()).toBe(400);
  });
});

test.describe("admin: reports and credentials", () => {
  test("the reports queue says plainly that an IP claim is not a DMCA process, and passes the accessibility check", async ({ page }) => {
    await signInAsTestAdmin(page);
    await page.goto("/admin/market/reports");
    await expect(page.getByRole("heading", { level: 1, name: "Listing reports" })).toBeVisible();
    await expect(page.getByTestId("ip-note")).toContainText(/not a DMCA process/i);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await page.addInitScript(() => window.localStorage.setItem("fn_admin_theme", "dark"));
    await page.reload();
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  });

  test("the reporter is shown to an admin, and only there", async ({ page, browser }) => {
    await signInAsTestAdmin(page);
    await page.goto("/admin/market/reports");
    const group = page.getByTestId("report-group").first();
    if ((await group.count()) > 0) await expect(group.getByTestId("report-row").first()).toContainText(/Reported by/);
    // The seller's own screens carry no reports.
    const ctx = await browser.newContext();
    const sellerPage = await ctx.newPage();
    await signInAsTestSeller(sellerPage);
    await sellerPage.goto("/account/seller/listings");
    await expect(sellerPage.locator("body")).not.toContainText(/Reported by/);
    await ctx.close();
  });

  test("the credentials console loads, shows the three tabs and the run-now button", async ({ page }) => {
    await signInAsTestAdmin(page);
    await page.goto("/admin/market/credentials");
    await expect(page.getByRole("heading", { level: 1, name: "Seller credentials" })).toBeVisible();
    for (const label of ["Waiting for a check", "Checked", "Closed"]) await expect(page.getByRole("button", { name: new RegExp(label) })).toBeVisible();
    await expect(page.getByRole("button", { name: "Run the daily check now" })).toBeVisible();
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  });

  test("an admin can run the daily credential check by hand", async ({ page }) => {
    await signInAsTestAdmin(page);
    await page.goto("/admin/market/credentials");
    await page.getByRole("button", { name: "Run the daily check now" }).click();
    await expect(page.getByTestId("credential-notice")).toContainText(/Done/);
  });
});

test.describe("seller: credentials", () => {
  test("the owner sees the page and either the form or the plain 'not open yet' note", async ({ page }) => {
    await signInAsTestSeller(page);
    await page.goto("/account/seller/credentials");
    await expect(page.getByRole("heading", { level: 1, name: "Credentials" })).toBeVisible();
    const closed = page.getByTestId("credentials-closed");
    if (await closed.count()) await expect(closed).toContainText(/aren't open yet/);
    else await expect(page.getByTestId("credential-form")).toBeVisible();
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  });

  test("a full number is refused: only the last four characters are accepted", async ({ page }) => {
    await signInAsTestSeller(page);
    const res = await page.request.post("/api/market/seller/credentials", { data: { kind: "INSURANCE", issuer: "Acme Mutual", referenceLast4: "1234567890" } });
    // 400 if credentials are open, 409 if the policy isn't set yet. Never a 2xx.
    expect([400, 409]).toContain(res.status());
  });
});
