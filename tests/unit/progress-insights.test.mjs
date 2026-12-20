// Run: node --test tests/unit/progress-insights.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { progressInsights } from "../../src/lib/progress-insights.ts";

const base = () => ({
  activePathways: 1,
  activeChallenges: 0,
  tybGamesPlayed: 0,
  tybGamesTotal: 8,
  tybGlobalStreak: 0,
  tybLongestStreak: 0,
});

test("nothing to say shows nothing", () => {
  assert.deepEqual(progressInsights(base()), []);
});

test("games-left needs at least one game played and some left", () => {
  const i = base();
  assert.equal(progressInsights(i).length, 0);
  i.tybGamesPlayed = 3;
  assert.match(progressInsights(i)[0].text, /^You have tried 3 of 8 Brain Builder games\. 5 are left/);
  i.tybGamesPlayed = 7;
  assert.match(progressInsights(i)[0].text, /1 is left/);
  i.tybGamesPlayed = 8;
  assert.equal(progressInsights(i).length, 0);
});

test("streak record shows only when the current streak is below the longest", () => {
  const i = base();
  i.tybLongestStreak = 1;
  assert.equal(progressInsights(i).length, 0);
  i.tybLongestStreak = 9;
  i.tybGlobalStreak = 9;
  assert.equal(progressInsights(i).length, 0);
  i.tybGlobalStreak = 3;
  assert.match(progressInsights(i)[0].text, /longest Brain Builder streak is 9 days\. You are on 3 now/);
  i.tybGlobalStreak = 0;
  assert.match(progressInsights(i)[0].text, /A new one starts with your next game/);
});

test("nothing-active needs both counts at zero", () => {
  const i = base();
  i.activePathways = 0;
  i.activeChallenges = 1;
  assert.equal(progressInsights(i).length, 0);
  i.activeChallenges = 0;
  assert.equal(progressInsights(i)[0].id, "nothing-active");
});

test("order is games, streak, then nothing-active, capped at three", () => {
  const i = { activePathways: 0, activeChallenges: 0, tybGamesPlayed: 2, tybGamesTotal: 8, tybGlobalStreak: 1, tybLongestStreak: 5 };
  const ids = progressInsights(i).map((x) => x.id);
  assert.deepEqual(ids, ["games-left", "streak-record", "nothing-active"]);
});
