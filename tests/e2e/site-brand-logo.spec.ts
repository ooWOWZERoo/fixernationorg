import { test, expect } from "@playwright/test";

test("official logo displays in both shared header and footer without a database override", async ({ page }) => {
  await page.route("**/api/public/site-settings", async (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ logoUrl: null }) }),
  );
  await page.goto("/");
  for (const landmark of ["banner", "contentinfo"] as const) {
    const logo = page.getByRole(landmark).getByRole("img", { name: "Fixer Nation", exact: true });
    await expect(logo).toBeVisible();
    await expect(logo).toHaveAttribute("src", "/images/trial-landing/fixer-nation-logo.png");
    await expect.poll(() => logo.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
    await expect(logo.locator("xpath=ancestor::a")).toHaveAttribute("href", "/");
  }
});

test("configured logo remains supported by both shared components", async ({ page }) => {
  const configured = "/images/trial-landing/fixer-nation-logo.png?configured";
  await page.route("**/api/public/site-settings", async (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ logoUrl: configured }) }),
  );
  await page.goto("/");
  for (const landmark of ["banner", "contentinfo"] as const) {
    await expect(page.getByRole(landmark).getByRole("img", { name: "Fixer Nation", exact: true })).toHaveAttribute("src", configured);
  }
});
