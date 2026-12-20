import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { signInAsTestMember } from "./helpers/auth";

test("account nav opens on the page's own section and switches between sections", async ({ page }) => {
  await signInAsTestMember(page);
  await page.goto("/account");

  const main = page.getByRole("main");
  const sections = main.getByRole("navigation", { name: "Account sections", exact: true });

  // The section switcher is always there; Settings lives in "Account".
  await expect(sections.getByRole("button", { name: "Account", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(sections.getByRole("button", { name: "My Journey", exact: true })).toHaveAttribute("aria-pressed", "false");

  const accountPages = main.getByRole("navigation", { name: "Account pages", exact: true });
  await expect(accountPages.getByRole("link", { name: "My Profile" })).toBeVisible();
  await expect(accountPages.getByRole("link", { name: "Settings", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(accountPages.getByRole("link", { name: "Security" })).toBeVisible();
  await expect(accountPages.getByRole("link", { name: "Billing" })).toBeVisible();
  await expect(accountPages.getByRole("link", { name: "Points" })).toBeVisible();

  // Switching shows the other section's pages.
  await sections.getByRole("button", { name: "My Journey", exact: true }).click();
  const journeyPages = main.getByRole("navigation", { name: "My Journey pages", exact: true });
  for (const name of ["Focus & Goals", "My Plan", "My Pathways", "My Challenges", "Daily Check-In", "Reflections", "My Progress", "Brain Builder"]) {
    await expect(journeyPages.getByRole("link", { name })).toBeVisible();
  }
  await expect(journeyPages.getByRole("link", { name: "Home", exact: true })).toBeVisible();
  await expect(accountPages).not.toBeVisible();

  // Role-specific sections should not appear for a plain MEMBER account
  await expect(sections.getByRole("button", { name: "Business" })).toHaveCount(0);
  await expect(sections.getByRole("button", { name: "Ambassador" })).toHaveCount(0);
});

test("a journey page opens the My Journey section with its link marked current", async ({ page }) => {
  await signInAsTestMember(page);
  await page.goto("/account/pathways");

  const main = page.getByRole("main");
  await expect(main.getByRole("button", { name: "My Journey", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(
    main.getByRole("navigation", { name: "My Journey pages", exact: true }).getByRole("link", { name: "My Pathways" })
  ).toHaveAttribute("aria-current", "page");
});

test("account nav has no serious accessibility violations", async ({ page }) => {
  await signInAsTestMember(page);
  await page.goto("/account/home");
  await expect(page.getByRole("navigation", { name: "My Journey pages", exact: true })).toBeVisible();
  const results = await new AxeBuilder({ page }).include("main nav").withTags(["wcag2a", "wcag2aa"]).analyze();
  const serious = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(serious, serious.map((v) => `${v.id}: ${v.nodes.map((n) => n.html.slice(0, 100)).join(" | ")}`).join("\n")).toEqual([]);
});

test("on a phone the links scroll sideways inside the nav instead of wrapping", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await signInAsTestMember(page);
  await page.goto("/account/home");
  const list = page.getByRole("navigation", { name: "My Journey pages", exact: true }).locator("ul");
  await expect(list).toBeVisible();
  // The nav itself must fit the screen (its row scrolls inside it). The site
  // header is outside this check on purpose: it is not part of the nav.
  const { listOverflows, navRight } = await page.evaluate(() => {
    const ul = document.querySelector('nav[aria-label="My Journey pages"] ul') as HTMLElement;
    const wrapper = ul.closest("nav") as HTMLElement;
    return {
      listOverflows: ul.scrollWidth > ul.clientWidth,
      navRight: Math.round(wrapper.getBoundingClientRect().right),
    };
  });
  expect(listOverflows).toBe(true);
  expect(navRight).toBeLessThanOrEqual(375);
});

test("header profile dropdown includes My Journey under My Profile, linking to /account/home", async ({ page }) => {
  await signInAsTestMember(page);
  await page.goto("/dashboard");

  const banner = page.getByRole("banner");
  await banner.getByRole("button").first().click();

  const profileLink = banner.getByRole("link", { name: "My Profile" });
  const journeyLink = banner.getByRole("link", { name: "My Journey" });

  await expect(profileLink).toBeVisible();
  await expect(journeyLink).toBeVisible();
  await expect(journeyLink).toHaveAttribute("href", "/account/home");

  // "under My Profile" — confirm ordering, not just presence
  const linkTexts = await banner.getByRole("link").allTextContents();
  expect(linkTexts.indexOf("My Journey")).toBe(linkTexts.indexOf("My Profile") + 1);

  await journeyLink.click();
  await expect(page).toHaveURL(/\/account\/home$/);
});
