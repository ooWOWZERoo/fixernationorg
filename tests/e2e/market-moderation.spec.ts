import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { signInAsTestAdmin, signInAsTestMember, signInAsTestSeller, signInAsTestSuperAdmin } from "./helpers/auth";

// Fixer Market listing review and categories (SP-M2c). Preview only, never production.
// AUTHORED, NOT RUN: it needs a Preview URL, the seeded test sellers and a listing the
// seller spec left in review.
//
// This spec WRITES to the Preview test database and sends nothing to a real person
// (email is simulated in Preview). It decides the first "E2E" listing waiting for
// review, so run market-seller-listings.spec.ts first; that leaves two. Category
// names carry a run id, so it can be repeated.
//
// Sign-ins come from the same env vars as the other specs (TEST_ADMIN_*,
// TEST_SUPER_ADMIN_*, TEST_SELLER1_*, TEST_MEMBER_*). Run scoped:
//   npx playwright test tests/e2e/market-moderation.spec.ts
const run = Date.now().toString(36);
const CATEGORY = "E2E category " + run;
const RENAMED = CATEGORY + " renamed";

async function dark(page: Page) {
  await page.addInitScript(() => window.localStorage.setItem("fn_admin_theme", "dark"));
}

test.describe("listing review: access", () => {
  test("a signed-in member is turned away from the pages and the APIs", async ({ page }) => {
    await signInAsTestMember(page);
    for (const path of ["/admin/market/moderation", "/admin/market/categories"]) {
      await page.goto(path);
      await expect(page, path).not.toHaveURL(/\/admin\/market/);
    }
    for (const path of ["/api/admin/market/moderation", "/api/admin/market/categories"]) {
      expect([401, 403], path).toContain((await page.request.get(path)).status());
    }
    expect([401, 403]).toContain((await page.request.post("/api/admin/market/moderation/anything/decision", { data: { action: "approve" } })).status());
    expect([401, 403]).toContain((await page.request.post("/api/admin/market/categories", { data: { name: "Nope" } })).status());
  });

  test("someone who is not signed in is sent to sign in", async ({ page }) => {
    await page.goto("/admin/market/moderation");
    await expect(page).toHaveURL(/\/signin/);
    await page.goto("/admin/market/categories");
    await expect(page).toHaveURL(/\/signin/);
  });

  test("a seller can't reach the admin APIs", async ({ page }) => {
    await signInAsTestSeller(page);
    expect([401, 403]).toContain((await page.request.get("/api/admin/market/moderation")).status());
    expect([401, 403]).toContain((await page.request.post("/api/admin/market/moderation/anything/decision", { data: { action: "approve" } })).status());
  });
});

test.describe("listing review: the admin console", () => {
  test("the queue loads, has no accessibility problems in light or dark, and shows the four tabs", async ({ page }) => {
    await signInAsTestAdmin(page);
    await page.goto("/admin/market/moderation");
    await expect(page.getByRole("heading", { level: 1, name: "Listing review" })).toBeVisible();
    for (const label of ["Waiting for review", "Live", "Taken off", "Sent back"]) {
      await expect(page.getByRole("button", { name: new RegExp(label) })).toBeVisible();
    }
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await dark(page);
    await page.reload();
    await expect(page.getByRole("heading", { level: 1, name: "Listing review" })).toBeVisible();
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  });

  test("a tab and an open listing live in the address, so Back and shared links work", async ({ page }) => {
    await signInAsTestAdmin(page);
    await page.goto("/admin/market/moderation");
    await page.getByRole("button", { name: /Live/ }).click();
    await expect(page).toHaveURL(/status=APPROVED/);
    await page.goBack();
    await expect(page).not.toHaveURL(/status=APPROVED/);
  });

  test("a bad status in the address is ignored rather than breaking the page", async ({ page }) => {
    await signInAsTestAdmin(page);
    await page.goto("/admin/market/moderation?status=nonsense&page=-3");
    await expect(page.getByRole("heading", { level: 1, name: "Listing review" })).toBeVisible();
    expect((await page.request.get("/api/admin/market/moderation?status=DRAFT")).status()).toBe(400);
  });
});

test.describe.serial("listing review: deciding", () => {
  let openedId = "";

  test("opening a listing shows what the reviewer needs, and rejecting needs a reason", async ({ page }) => {
    await signInAsTestAdmin(page);
    await page.goto("/admin/market/moderation");
    const row = page.getByTestId("mod-row").filter({ hasText: "E2E" }).first();
    test.skip((await row.count()) === 0, "No E2E listing is waiting. Run market-seller-listings.spec.ts first.");
    await row.getByRole("button").first().click();
    await expect(page).toHaveURL(/[?&]id=/);
    openedId = new URL(page.url()).searchParams.get("id") ?? "";
    const panel = page.getByTestId("mod-panel");
    await expect(panel).toBeVisible();
    await expect(page.getByTestId("mod-status")).toContainText("Waiting for review");
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

    await page.getByTestId("mod-reject").click();
    await expect(page.getByTestId("mod-reject-send")).toBeDisabled();
    await expect(page.getByTestId("mod-reject-preview")).toContainText("Tick something or write a note.");
    await page.getByLabel("Doesn't fit its category").check();
    await expect(page.getByTestId("mod-reject-preview")).toContainText("doesn't fit the category");
    await expect(page.getByTestId("mod-reject-send")).toBeEnabled();
    await page.getByLabel("Anything to add").fill("x".repeat(1000));
    await expect(page.getByTestId("mod-reject-send")).toBeDisabled();
  });

  test("sending a listing back saves the reason and tells the seller", async ({ page }) => {
    test.skip(openedId === "", "Needs the listing the last test opened.");
    await signInAsTestAdmin(page);
    await page.goto("/admin/market/moderation?id=" + encodeURIComponent(openedId));
    await page.getByTestId("mod-reject").click();
    await page.getByLabel("Pictures are missing or don't show the item").check();
    await page.getByLabel("Anything to add").fill("Please add a second picture.");
    await page.getByTestId("mod-reject-send").click();
    await expect(page.getByTestId("mod-notice")).toContainText("Sent back");
    await expect(page.getByTestId("mod-status")).toContainText("Sent back");

    await signInAsTestSeller(page);
    const res = await (await page.request.get("/api/market/seller/listings/" + encodeURIComponent(openedId))).json();
    expect(res.listing.status).toBe("REJECTED");
    expect(res.listing.rejectionReason).toContain("Please add a second picture.");
  });

  test("the seller fixes it, sends it again, and the admin approves it", async ({ page }) => {
    test.skip(openedId === "", "Needs the listing the last test opened.");
    await signInAsTestSeller(page);
    const base = "/api/market/seller/listings/" + encodeURIComponent(openedId);
    const l = (await (await page.request.get(base)).json()).listing;
    const media = l.media.map((m: { kind: string; url: string }) => ({ kind: m.kind, url: m.url }));
    const patch = await page.request.patch(base, {
      data: { type: l.type, title: l.title, description: l.description + " Now with more detail.", categoryId: l.categoryId, taxCode: null, priceCents: l.priceCents, handlingDays: l.handlingDays, shippingProfileId: l.shippingProfileId, variants: [], media, service: null, returns: { accepted: false } },
    });
    expect(patch.status()).toBe(200);
    expect((await page.request.post(base + "/submit", { data: {} })).status()).toBe(200);

    await signInAsTestAdmin(page);
    await page.goto("/admin/market/moderation?id=" + encodeURIComponent(openedId));
    await page.getByTestId("mod-approve").click();
    await page.getByRole("dialog").getByRole("button", { name: "Approve it" }).click();
    await expect(page.getByTestId("mod-notice")).toContainText("Approved");
    await expect(page.getByTestId("mod-status")).toContainText("Live");
  });

  test("a live listing can be taken off, and the seller can't edit or put it back", async ({ page }) => {
    test.skip(openedId === "", "Needs the listing the last test opened.");
    await signInAsTestAdmin(page);
    await page.goto("/admin/market/moderation?id=" + encodeURIComponent(openedId));
    await page.getByTestId("mod-unpublish").click();
    await expect(page.getByTestId("mod-unpublish-send")).toBeDisabled();
    await page.getByLabel("Why is it coming down?").fill("E2E takedown check.");
    await page.getByTestId("mod-unpublish-send").click();
    await expect(page.getByTestId("mod-notice")).toContainText("Taken off");
    await expect(page.getByTestId("mod-status")).toContainText("Taken off");

    await signInAsTestSeller(page);
    const base = "/api/market/seller/listings/" + encodeURIComponent(openedId);
    const l = (await (await page.request.get(base)).json()).listing;
    expect(l.status).toBe("UNPUBLISHED");
    expect(l.unpublishedBy).toBe("ADMIN");
    const media = l.media.map((m: { kind: string; url: string }) => ({ kind: m.kind, url: m.url }));
    const edit = await page.request.patch(base, {
      data: { type: l.type, title: l.title + " again", description: l.description, categoryId: l.categoryId, taxCode: null, priceCents: l.priceCents, handlingDays: l.handlingDays, shippingProfileId: l.shippingProfileId, variants: [], media, service: null },
    });
    expect(edit.status()).toBe(409);
    expect((await edit.json()).code).toBe("listing_taken_down");
    expect((await page.request.post(base + "/submit", { data: {} })).status()).toBe(409);
    expect((await page.request.post(base + "/unpublish", { data: {} })).status()).toBe(409);
    await page.goto("/account/seller/listings/" + encodeURIComponent(openedId));
    await expect(page.getByTestId("listing-taken-down")).toContainText("E2E takedown check.");
    await expect(page.getByRole("button", { name: "Save changes" })).toHaveCount(0);
  });

  test("an admin can put it back", async ({ page }) => {
    test.skip(openedId === "", "Needs the listing the last test opened.");
    await signInAsTestAdmin(page);
    await page.goto("/admin/market/moderation?id=" + encodeURIComponent(openedId));
    await page.getByTestId("mod-reinstate").click();
    await page.getByRole("dialog").getByRole("button", { name: "Put it back" }).click();
    await expect(page.getByTestId("mod-notice")).toContainText("Back on the shop");
    await expect(page.getByTestId("mod-status")).toContainText("Live");
  });

  test("the decision API refuses bad requests", async ({ page }) => {
    await signInAsTestAdmin(page);
    const url = "/api/admin/market/moderation/" + encodeURIComponent(openedId || "missing") + "/decision";
    expect((await page.request.post(url, { data: { action: "reject" } })).status()).toBe(400);
    expect((await page.request.post(url, { data: { action: "reject", reason: "  " } })).status()).toBe(400);
    expect((await page.request.post(url, { data: { action: "reject", reason: "x".repeat(1001) } })).status()).toBe(400);
    expect((await page.request.post(url, { data: { action: "explode" } })).status()).toBe(400);
    expect((await page.request.post("/api/admin/market/moderation/missing/decision", { data: { action: "approve" } })).status()).toBe(404);
    expect((await page.request.get(url)).status()).toBe(405);
  });
});

test.describe.serial("categories", () => {
  test("the page loads without accessibility problems in light and dark", async ({ page }) => {
    await signInAsTestAdmin(page);
    await page.goto("/admin/market/categories");
    await expect(page.getByRole("heading", { level: 1, name: "Categories" })).toBeVisible();
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await dark(page);
    await page.reload();
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  });

  test("an admin adds a category, renames it and sees it in the list", async ({ page }) => {
    await signInAsTestAdmin(page);
    await page.goto("/admin/market/categories");
    await page.getByRole("button", { name: "Add a category" }).click();
    const form = page.getByRole("region", { name: "Add a category" });
    await form.getByLabel("Name").fill(CATEGORY);
    await form.getByRole("button", { name: "Add category" }).click();
    await expect(page.getByTestId("category-notice")).toContainText("Category added");
    const row = page.getByTestId("category-row").filter({ hasText: CATEGORY });
    await expect(row).toBeVisible();
    await row.getByRole("button", { name: "Edit" }).click();
    await page.getByLabel("Name").last().fill(RENAMED);
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByTestId("category-row").filter({ hasText: RENAMED })).toBeVisible();
  });

  test("a plain admin can't change a tax code, a Super Admin can", async ({ page }) => {
    await signInAsTestAdmin(page);
    await page.goto("/admin/market/categories");
    await page.getByTestId("category-row").filter({ hasText: RENAMED }).getByRole("button", { name: "Edit" }).click();
    await expect(page.getByLabel("Tax code")).toBeDisabled();
    const id = await page.evaluate(async (name) => {
      const r = await fetch("/api/admin/market/categories");
      const j = await r.json();
      return j.categories.find((c: { name: string }) => c.name === name)?.id as string;
    }, RENAMED);
    expect((await page.request.patch("/api/admin/market/categories/" + id, { data: { taxCode: "txcd_10000000" } })).status()).toBe(403);

    await signInAsTestSuperAdmin(page);
    await page.goto("/admin/market/categories");
    await page.getByTestId("category-row").filter({ hasText: RENAMED }).getByRole("button", { name: "Edit" }).click();
    await page.getByLabel("Tax code").fill("not-a-code");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByTestId("category-error")).toContainText("txcd_");
    await page.getByLabel("Tax code").fill("txcd_10000000");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByTestId("category-row").filter({ hasText: RENAMED })).toContainText("txcd_10000000");
  });

  test("categories go two levels deep and no further", async ({ page }) => {
    await signInAsTestAdmin(page);
    const list = async () => (await (await page.request.get("/api/admin/market/categories")).json()).categories as { id: string; name: string }[];
    const parent = (await list()).find((c) => c.name === RENAMED)!;
    const child = await page.request.post("/api/admin/market/categories", { data: { name: CATEGORY + " child", parentId: parent.id } });
    expect(child.status()).toBe(201);
    const childId = (await child.json()).category.id;
    const grandchild = await page.request.post("/api/admin/market/categories", { data: { name: CATEGORY + " grandchild", parentId: childId } });
    expect(grandchild.status()).toBe(400);
    expect((await page.request.patch("/api/admin/market/categories/" + parent.id, { data: { parentId: childId } })).status()).toBe(400);
    // The web address has to be unique.
    const taken = (await (await page.request.get("/api/admin/market/categories")).json()).categories.find((c: { id: string }) => c.id === childId).slug;
    expect((await page.request.post("/api/admin/market/categories", { data: { name: "Clash", slug: taken } })).status()).toBe(409);
  });

  test("moving a category up and down saves the order", async ({ page }) => {
    await signInAsTestAdmin(page);
    await page.goto("/admin/market/categories");
    const names = async () => page.getByTestId("category-row").locator("th span.font-bold").allTextContents();
    const before = await names();
    const i = before.indexOf(RENAMED);
    test.skip(i < 1, "The test category isn't in a place that can move up.");
    await page.getByRole("button", { name: `Move ${RENAMED} up` }).click();
    await expect(page.getByTestId("category-notice")).toContainText("Order saved");
    expect((await names()).indexOf(RENAMED)).toBeLessThan(i);
    await page.getByRole("button", { name: `Move ${RENAMED} down` }).click();
    await expect(page.getByTestId("category-notice")).toContainText("Order saved");
  });

  test("turning a category off asks first and says what it does, then it can be deleted when empty", async ({ page }) => {
    await signInAsTestAdmin(page);
    await page.goto("/admin/market/categories");
    const row = () => page.getByTestId("category-row").filter({ hasText: RENAMED });
    await row().getByRole("button", { name: "Turn off" }).click();
    await expect(page.getByRole("dialog")).toContainText("Sellers won't be able to pick it");
    await page.getByRole("dialog").getByRole("button", { name: "Turn it off" }).click();
    await expect(row()).toContainText("Off");
    await row().getByRole("button", { name: "Turn on" }).click();
    await expect(row()).toContainText("Open");
    // This one has a subcategory, so it can't be deleted until that goes.
    await expect(row().getByRole("button", { name: `Delete ${RENAMED}` })).toBeDisabled();
    const child = page.getByTestId("category-row").filter({ hasText: CATEGORY + " child" });
    await child.getByRole("button", { name: /Delete/ }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Delete it" }).click();
    await expect(child).toHaveCount(0);
    await row().getByRole("button", { name: `Delete ${RENAMED}` }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Delete it" }).click();
    await expect(row()).toHaveCount(0);
  });

  test("a category with listings can't be deleted", async ({ page }) => {
    await signInAsTestAdmin(page);
    const cats = (await (await page.request.get("/api/admin/market/categories")).json()).categories as { id: string; listingCount: number }[];
    const used = cats.find((c) => c.listingCount > 0);
    test.skip(!used, "No category has a listing yet.");
    const res = await page.request.delete("/api/admin/market/categories/" + used!.id);
    expect(res.status()).toBe(409);
    expect((await res.json()).code).toBe("category_in_use");
  });
});
