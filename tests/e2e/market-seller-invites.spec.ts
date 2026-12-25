import { randomBytes } from "node:crypto";
import { test, expect, type Browser, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { signInAsTestAdmin, signInAsTestMember } from "./helpers/auth";

// Fixer Market seller invitations (SP-M1e). Preview only, never production.
//
// This spec WRITES to the Preview test database: each run invites a new made-up
// tester, who accepts and becomes a draft TEST seller. The account and seller
// stay behind, because a seller's owner can't be deleted.
//
// Email is simulated in Preview, so the admin's one-time link is how the tester gets in.
// The last step needs market.enabled on; set TEST_MARKET_FLAG=on once that's true.
// Run scoped:
//   npx playwright test tests/e2e/market-seller-invites.spec.ts
const ON = (process.env.TEST_MARKET_FLAG ?? "off").toLowerCase() === "on";
const newEmail = () => `e2e-invite-${Date.now()}-${randomBytes(3).toString("hex")}@fixernation-preview.test`;

async function invite(page: Page, email: string, shop: string): Promise<string> {
  await page.goto("/admin/market/sellers");
  await page.getByRole("button", { name: "Invite a seller", exact: true }).click();
  const form = page.getByRole("form", { name: "Invite a seller" });
  await form.getByLabel("Email").fill(email);
  await form.getByLabel("Shop name").fill(shop);
  await form.getByLabel("This is a test seller").check();
  await form.getByRole("button", { name: "Send invitation" }).click();
  await expect(page.getByRole("heading", { name: `Invitation ready for ${email}` })).toBeFocused();
  return page.getByLabel("Invitation link").inputValue();
}

async function freshPage(browser: Browser): Promise<Page> {
  return (await browser.newContext({ storageState: undefined })).newPage();
}

test("an admin invites a tester, who accepts, sets a password and lands on the checklist", async ({ page, browser }) => {
  const email = newEmail();
  const shop = "E2E Invited Shop " + randomBytes(3).toString("hex");
  const password = randomBytes(18).toString("base64url");
  await signInAsTestAdmin(page);
  const link = await invite(page, email, shop);
  const path = new URL(link).pathname;

  // The admin is signed in as someone else, so the link isn't for them.
  await page.goto(path);
  await expect(page.getByTestId("invite-wrong_account")).toContainText(email);

  const guest = await freshPage(browser);
  await guest.goto(path);
  await expect(guest.getByRole("heading", { level: 1, name: "You're invited to sell on Fixer Market" })).toBeVisible();
  const axe = await new AxeBuilder({ page: guest }).withTags(["wcag2a", "wcag2aa"]).include("main").analyze();
  expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id)).toEqual([]);
  await guest.getByLabel("Your name").fill("E2E Tester");
  await guest.getByRole("button", { name: "Accept and choose a password" }).click();

  await expect(guest).toHaveURL(/\/reset-password\?/);
  await guest.getByLabel("New password").fill(password);
  await guest.getByLabel("Confirm password").fill(password);
  await guest.getByRole("button", { name: "Set new password" }).click();
  await expect(guest).toHaveURL(/\/signin/, { timeout: 15000 });
  await guest.getByLabel("Email address").fill(email);
  await guest.getByLabel("Password").fill(password);
  await guest.getByRole("button", { name: "Sign in" }).click();

  if (ON) {
    await expect(guest).toHaveURL(/\/account\/seller/, { timeout: 15000 });
    await expect(guest.getByRole("heading", { level: 1, name: shop })).toBeVisible();
    await expect(guest.getByTestId("test-badge")).toBeVisible();
    await expect(guest.getByRole("list", { name: "Setup steps" }).locator(":scope > li")).toHaveCount(4);
    await expect(guest.getByTestId("step-agreement").getByRole("link", { name: "Read and sign" })).toBeVisible();
  } else {
    await expect(guest).toHaveURL(/\/dashboard/, { timeout: 15000 });
  }

  const reused = await freshPage(browser);
  await reused.goto(path);
  await expect(reused.getByTestId("invite-used")).toBeVisible();

  // The admin sees the same checklist, the badge and the audit trail.
  await page.goto("/admin/market/sellers?test=only&q=" + encodeURIComponent(shop));
  await expect(page.getByRole("table").getByTestId("test-badge")).toBeVisible();
  await page.getByRole("table").getByRole("link", { name: shop }).click();
  await expect(page.getByRole("region", { name: "Setup" })).toContainText("Agreement signed");
  await expect(page.getByRole("list", { name: "Seller history" })).toContainText("Seller created from an invitation");
});

test("resending replaces the link and revoking ends it", async ({ page, browser }) => {
  const email = newEmail();
  await signInAsTestAdmin(page);
  const first = new URL(await invite(page, email, "E2E Revoked Shop")).pathname;
  await page.getByRole("button", { name: "Done" }).click();

  const row = page.getByRole("list", { name: "Seller invitations" }).getByRole("listitem").filter({ hasText: email });
  await row.getByRole("button", { name: /^Resend/ }).click();
  await expect(page.getByLabel("Invitation link")).toBeVisible();
  const second = new URL(await page.getByLabel("Invitation link").inputValue()).pathname;
  expect(second).not.toBe(first);

  const guest = await freshPage(browser);
  expect((await guest.goto(first))?.status()).toBe(404);
  await expect(guest.getByTestId("invite-invalid")).toBeVisible();
  await guest.goto(second);
  await expect(guest.getByTestId("invite-ready")).toBeVisible();

  await row.getByRole("button", { name: /^Revoke/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Revoke invitation" }).click();
  await expect(row).toContainText("Revoked");
  expect((await guest.goto(second))?.status()).toBe(410);
  await expect(guest.getByTestId("invite-revoked")).toBeVisible();
});

test("only admins can invite, resend or revoke", async ({ page }) => {
  await signInAsTestMember(page);
  const url = "/api/admin/market/invitations";
  expect((await page.request.get(url)).status()).toBe(403);
  expect((await page.request.post(url, { data: { email: newEmail(), displayName: "No" } })).status()).toBe(403);
  expect((await page.request.post(url + "/fno-preview-market-invitation", { data: {} })).status()).toBe(403);
  expect((await page.request.delete(url + "/fno-preview-market-invitation")).status()).toBe(403);
});
