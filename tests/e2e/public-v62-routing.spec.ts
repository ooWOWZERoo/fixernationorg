import { test, expect } from "@playwright/test";

const publicPages = [
  [
    "/ask-the-fixer",
    "Asking for Help Is a Fixer Strength."
  ],
  [
    "/become-an-ambassador",
    "Make positivity contagious."
  ],
  [
    "/become-an-affiliate",
    "Make positivity contagious."
  ],
  [
    "/become-a-provider",
    "Even Fixers Need Fixers."
  ],
  [
    "/blog",
    "New Perspectives. New Possibilities. New Answers."
  ],
  [
    "/books",
    "Every Story Offers an Opportunity to Grow."
  ],
  [
    "/morning-boost",
    "Start Every Day With a Fixer Mindset."
  ],
  [
    "/join",
    "You Are the Fixer. Your journey starts here."
  ],
  [
    "/resources",
    "Tools for a healthier mind."
  ],
  [
    "/ambassadors",
    "Fixers Helping Fixers."
  ],
  [
    "/contact",
    "Let’s connect."
  ],
  [
    "/challenges",
    "Find your path forward."
  ],
  [
    "/pathways",
    "Find your path forward."
  ],
  [
    "/events",
    "Good things grow together."
  ],
  [
    "/providers",
    "Even Fixers Need Fixers."
  ],
  [
    "/issues",
    "Life has issues. Let’s find answers."
  ],
  [
    "/service-provider",
    "Even Fixers Need Fixers."
  ],
  [
    "/brand-ambassador",
    "Make positivity contagious."
  ],
  [
    "/signin",
    "Sign in to your account"
  ]
] as const;

for (const [path, heading] of publicPages) {
  test(`public route ${path} preserves its URL and has the approved heading`, async ({ page }) => {
    const response = await page.goto(path);
    expect(response?.status()).toBe(200);
    await expect(page).toHaveURL(new RegExp((path as string) === "/" ? "/$" : path + "(?:\\?.*)?$"));
    await expect(page.getByRole("heading", { level: 1, name: heading, exact: true })).toBeVisible();
  });
}

const destinations = [
  "/", "/about", "/contact", "/issues", "/challenges", "/pathways", "/morning-boost",
  "/books", "/blog", "/resources", "/network", "/events", "/providers", "/ambassadors",
  "/join", "/service-provider", "/brand-ambassador", "/become-a-provider",
  "/become-an-ambassador", "/become-an-affiliate", "/ask-the-fixer",
];

test("desktop navigation retains every public destination and keyboard-accessible sublinks", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  for (const destination of destinations) {
    await expect(nav.locator(`a[href="${destination}"]`)).toHaveCount(1);
  }
  await nav.getByRole("link", { name: "Issues & Answers", exact: true }).focus();
  await expect(nav.getByRole("link", { name: "Fixer Challenges" })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Growth Pathways" })).toBeVisible();
});

test("mobile navigation retains every public destination and closes after choosing one", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto("/");
  await page.getByRole("button", { name: "Open menu" }).click();
  const nav = page.getByRole("navigation", { name: "Mobile navigation" });
  for (const destination of destinations) {
    await expect(nav.locator(`a[href="${destination}"]`)).toHaveCount(1);
  }
  await nav.getByRole("link", { name: "Fixer Challenges" }).click();
  await expect(page).toHaveURL(/\/challenges$/);
  await expect(page.getByRole("button", { name: "Open menu" })).toBeVisible();
});
