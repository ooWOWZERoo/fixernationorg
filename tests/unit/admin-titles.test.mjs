// Run: node --test tests/unit/admin-titles.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { adminPageTitle } from "../../src/lib/admin-titles.ts";

test("only admin routes get a default title", () => {
  assert.equal(adminPageTitle("/"), null);
  assert.equal(adminPageTitle("/account/home"), null);
  assert.equal(adminPageTitle("/administrators"), null);
});

test("the dashboard and list pages use the sidebar names", () => {
  assert.equal(adminPageTitle("/admin"), "Dashboard — Admin");
  assert.equal(adminPageTitle("/admin/users"), "Users — Admin");
  assert.equal(adminPageTitle("/admin/automations"), "Journeys — Admin");
  assert.equal(adminPageTitle("/admin/team"), "Invite admin — Admin");
  assert.equal(adminPageTitle("/admin/tune-your-brain/content"), "Brain Builder content — Admin");
});

test("new and detail pages name the record", () => {
  assert.equal(adminPageTitle("/admin/blog/new"), "New Insights post — Admin");
  assert.equal(adminPageTitle("/admin/blog/[id]"), "Insights post details — Admin");
  assert.equal(adminPageTitle("/admin/tune-your-brain/badges/[id]"), "Badge details — Admin");
  assert.equal(adminPageTitle("/admin/message-templates/[key]"), "Message template — Admin");
});

test("special pages have their own names", () => {
  assert.equal(adminPageTitle("/admin/users/grant-membership"), "Grant a membership — Admin");
  assert.equal(adminPageTitle("/admin/book-orders/grant"), "Grant a test order — Admin");
  assert.equal(adminPageTitle("/admin/contacts/import"), "Import contacts — Admin");
  assert.equal(adminPageTitle("/admin/groups/[id]/requests"), "Group join requests — Admin");
  assert.equal(adminPageTitle("/admin/campaigns/[id]/edit"), "Edit campaign — Admin");
});

test("a section name that is a prefix of another does not capture it", () => {
  // /admin/contact is a section too; /admin/contacts must not match it.
  assert.equal(adminPageTitle("/admin/contacts"), "Contacts — Admin");
  assert.equal(adminPageTitle("/admin/contact"), "Contact — Admin");
});

test("an unknown admin page falls back to its own last path piece, never empty", () => {
  assert.equal(adminPageTitle("/admin/some-new-page"), "Some new page — Admin");
  assert.equal(adminPageTitle("/admin/lists/[id]/export"), "Export — Lists — Admin");
  for (const p of ["/admin/x", "/admin/[id]", "/admin/"]) assert.ok(adminPageTitle(p).length > 8, p);
});
