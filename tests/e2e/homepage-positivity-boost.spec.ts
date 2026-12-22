import { test, expect } from "@playwright/test";

test("live Daily Positivity Boost renders after the V6.2 hero and before the next content section", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("Your Daily Positivity Boost").first()).toBeVisible();
  await expect(page.getByText("A little something positive for today.")).toBeVisible();
  await expect(page.getByText("New positivity, every day.")).toBeVisible();
  const hero = await page.getByRole("heading", { level: 1, name: /You Are\s+the Fixer/i }).boundingBox();
  const boost = await page.getByText("A little something positive for today.").boundingBox();
  const next = await page.getByRole("heading", { name: /Better thinking begins here/i }).boundingBox();
  expect(hero).not.toBeNull(); expect(boost).not.toBeNull(); expect(next).not.toBeNull();
  expect(hero!.y).toBeLessThan(boost!.y); expect(boost!.y).toBeLessThan(next!.y);
  await expect(page.locator("#daily-positivity-boost p.font-display")).toHaveText(/\S/);
});
