import { test, expect } from "@playwright/test";
import { signInAsTestMember } from "./helpers/auth";

test("admin deep link preserves destination through shared sign-in", async ({ page }) => {
  await page.goto("/admin");
  await expect(page).toHaveURL(/\/signin\?callbackUrl=%2Fadmin/i);
  const email = process.env.TEST_ADMIN_EMAIL;
  const password = process.env.TEST_ADMIN_PASSWORD;
  if (!email || !password) throw new Error("Missing isolated Preview admin fixture credentials");
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/admin\/?$/, { timeout: 15000 });
});

test("member session remains barred from administrator pages", async ({ page }) => {
  await signInAsTestMember(page);
  await page.goto("/admin");
  await expect(page).toHaveURL(/\/$/);
  const response = await page.request.get("/api/admin/settings");
  expect(response.status()).toBe(403);
});
