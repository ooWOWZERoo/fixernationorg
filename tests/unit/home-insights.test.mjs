// Run: node --test tests/unit/home-insights.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { homeInsights } from "../../src/lib/home-insights.ts";

const base = () => ({
  streak: 0,
  hasIncompleteDailyGoal: false,
  tuneUpHref: "/tune-your-brain/x",
  savedTitle: null,
  savedHref: "/challenges/y",
});

test("nothing to say shows nothing", () => {
  assert.deepEqual(homeInsights(base()), []);
});

test("streak nudge needs an unfinished goal and a streak above 1", () => {
  const i = base();
  i.hasIncompleteDailyGoal = true;
  i.streak = 1;
  assert.equal(homeInsights(i).length, 0);
  i.streak = 2;
  const [a] = homeInsights(i);
  assert.match(a.text, /^Your 2-day streak/);
  assert.equal(a.href, "/tune-your-brain/x");
  i.hasIncompleteDailyGoal = false;
  assert.equal(homeInsights(i).length, 0);
});

test("saved suggestion shows its title and link", () => {
  const i = base();
  i.savedTitle = "Calm under pressure";
  const [a] = homeInsights(i);
  assert.equal(a.text, 'You saved "Calm under pressure" for later.');
  assert.equal(a.href, "/challenges/y");
});

test("streak comes first when both apply", () => {
  const i = base();
  i.hasIncompleteDailyGoal = true;
  i.streak = 5;
  i.savedTitle = "T";
  const out = homeInsights(i);
  assert.equal(out.length, 2);
  assert.equal(out[0].id, "streak-at-risk");
});
