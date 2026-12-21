import { test, expect } from "@playwright/test";
import { signInAsTestMember, signInAsTestAdmin, signInAsTestProvider, signInAsTestAmbassador } from "./helpers/auth";

test("member journey has the real daily tools and no admin access", async ({ page }) => {
  await signInAsTestMember(page);
  await page.goto("/account/home");
  await expect(page.locator("[data-v62-member-shell]")).toContainText("Living the Fixer Life");
  await expect(page.getByRole("navigation", {name:"Your daily practice"}).getByRole("link", { name:"My Journey" })).toBeVisible();
  for (const href of ["/account/actions", "/account/my-plan", "/account/checkin", "/account/focus", "/account/progress", "/tune-your-brain"]) {
    await expect(page.getByRole("navigation", { name: "My Journey pages" }).locator(`a[href="${href}"]`)).toHaveCount(1);
  }
  for (const href of ["/morning-boost", "/issues", "/network"]) {
    await expect(page.getByRole("main").locator(`a[href="${href}"]`).first()).toBeVisible();
  }
  await page.getByRole("navigation", {name:"Your daily practice"}).getByRole("link", {name:"My Journey"}).click();
  await expect(page.getByRole("heading", {level:1,name:"Living the Fixer Life™."})).toBeVisible();
  await page.goto("/admin");
  await expect(page).not.toHaveURL(/\/admin(?:\/|$)/);
  const denied = await page.request.get("/api/admin/nav-counts");
  expect([401, 403]).toContain(denied.status());
});

test("provider retains its own profile, contacts and campaigns", async ({ page }) => {
  await signInAsTestProvider(page);
  await page.goto("/account/business");
  await expect(page.locator("[data-v62-member-shell]")).toContainText("Even Fixers Need Fixers.");
  const nav = page.getByRole("navigation", { name: "Business pages" });
  for (const href of ["/account/business", "/account/provider/contacts", "/account/provider/campaigns"]) {
    await expect(nav.locator(`a[href="${href}"]`)).toHaveCount(1);
  }
  await expect(nav.locator('a[href="/account/commissions"]')).toHaveCount(0);
});

test("ambassador retains its own role tools", async ({ page }) => {
  await signInAsTestAmbassador(page);
  await page.goto("/account/ambassador");
  await expect(page.locator("[data-v62-member-workspace]")).toContainText("Make positivity contagious.");
  const nav = page.getByRole("navigation", { name: "Ambassador pages" });
  for (const href of ["/account/ambassador", "/account/ambassador/materials", "/account/referrals", "/account/commissions"]) {
    await expect(nav.locator(`a[href="${href}"]`)).toHaveCount(1);
  }
});

test("admin workspace groups preserve all existing admin navigation targets", async ({ page }) => {
  await signInAsTestAdmin(page);
  await page.goto("/admin");
  await expect(page.getByRole("heading", { level: 1, name: "Fixer Nation Command Center" })).toBeVisible();
  const nav = page.getByRole("navigation", { name: "Admin workspaces" });
  for (const [group, hrefs] of [["Member management",["/admin/users"]],["Applications & onboarding",["/admin/applications","/admin/message-templates"]],["CRM & contacts",["/admin/contacts","/admin/custom-fields","/admin/lists"]],["Content Studio",["/admin/blog","/admin/resources","/admin/morning-boost","/admin/positivity-boosts","/admin/release-notes"]],["Growth Studio",["/admin/focus-areas","/admin/issue-topics","/admin/pathways","/admin/challenges","/admin/tune-your-brain/content","/admin/tune-your-brain/badges","/admin/tune-your-brain/users"]],["Marketing Studio",["/admin/campaigns","/admin/email-templates","/admin/automations","/admin/suppression"]],["Community & events",["/admin/groups","/admin/events","/admin/loyalty","/admin/contact"]],["Ask The Fixer inbox",["/admin/questions"]],["Partner management",["/admin/territories","/admin/territory-requests","/admin/affiliates","/admin/commissions"]],["Commerce & memberships",["/admin/products","/admin/gift-codes","/admin/memberships","/admin/book-orders"]],["Media library",["/admin/media"]],["System administration",["/admin/team","/admin/settings","/admin/blocked-emails"]],["Audit & accountability",["/admin/audit"]]] as [string,string[]][]) {
    const button = nav.getByRole("button", { name: group, exact: true });
    if (await button.getAttribute("aria-expanded") === "false") await button.click();
    for (const href of hrefs) await expect(nav.locator(`a[href="${href}"]`)).toHaveCount(1);
  }
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await expect(page.getByRole("button", { name: "Switch to light mode" })).toBeVisible();
  await page.getByRole("button", { name: "Switch to light mode" }).click();
});

test("admin prototype workspace overviews have real management destinations", async ({ page }) => {
  await signInAsTestAdmin(page);
  for (const [key, title] of [["members","Member management"],["crm","CRM & contacts"],["content","Content Studio"],["growth","Growth Studio"],["marketing","Marketing Studio"],["community","Community & events"],["questions","Ask The Fixer inbox"],["applications","Applications & onboarding"],["partners","Partner management"],["commerce","Commerce & memberships"],["media","Media library"],["analytics","Analytics & intelligence"],["settings","System administration"],["audit","Audit & accountability"]]) {
    await page.goto("/admin?workspace="+key);
    await expect(page.locator("[data-v62-admin-panel='"+key+"']")).toBeVisible();
    await expect(page.getByRole("heading",{level:1,name:title})).toBeVisible();
    await expect(page.getByRole("heading",{name:"Management tools"})).toBeVisible();
  }
});
