import { test, expect } from "@playwright/test";

test("approved homepage routes, section anchors and issue discovery resolve", async ({ page }) => {
  await page.goto("/");
  const main = page.locator(".fn-v62");
  await expect(main.getByRole("heading", { level: 1, name: /You Are\s+the Fixer/i })).toBeVisible();
  await expect(main.getByRole("heading", { name: /What is a Fixer/i })).toBeVisible();
  const choices = [
    ["Find clarity", "/issues"], ["Build better habits", "/challenges"],
    ["Feel connected", "/network"], ["Find direction", "/pathways"],
    ["Change my perspective", "/morning-boost"], ["Work through an issue", "/ask-the-fixer"],
  ];
  for (const [name, href] of choices) {
    await main.getByRole("button", { name, exact: false }).click();
    await expect(main.getByRole("button", { name, exact: false })).toHaveAttribute("aria-pressed", "true");
    await expect(main.locator("#rec-link")).toHaveAttribute("href", href);
  }
  await expect(main.getByRole("link", { name: "Explore Brain Builder" })).toHaveAttribute("href", "/tune-your-brain");
  const brokenAnchors = await main.locator('a[href^="#"]').evaluateAll(links => links.map(a => a.getAttribute("href")!).filter(h => !document.getElementById(h.slice(1))));
  expect(brokenAnchors).toEqual([]);
  await expect(main.locator('a[href^="#public/"],a[href^="#member/"]')).toHaveCount(0);
});

test("About retains founder message and existing book, question and membership destinations", async ({ page }) => {
  await page.goto("/about");
  await expect(page.getByRole("heading", { level: 1, name: /Discover the Fixer Within You/i })).toBeVisible();
  await expect(page.getByText("From the moment we take our first breath, our journey of fixing things begins.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Four Titles, One Philosophy" })).toBeVisible();
  for (const href of ["/books", "/ask-the-fixer", "/join"]) await expect(page.locator(`main a[href="${href}"]`).first()).toBeVisible();
});
