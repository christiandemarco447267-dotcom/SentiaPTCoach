// Dec 28, 2026: Leagues in the nav + private usage stats (funnel, feature use, day-7 return without IDs).
import assert from "node:assert/strict";
import { test } from "node:test";
import { ANALYTICS_EVENTS, cohortWeek, daysSince, FUNNEL_STEPS, localDay, privacySignalFrom, RETURN_BUCKETS, returnBucket, USAGE_KEY, visitPlan } from "./analytics";
import { isSentiaKey } from "./data-deletion";
import { LEAGUES_IN_NAV, paletteResults, visibleNav } from "./nav";
import { FEATURE_EVENTS, FUNNEL_STEPS as SERVER_STEPS, RETURN_BUCKETS as SERVER_BUCKETS, SIGNUP_METHOD_EVENTS } from "../../worker/src/usage";

const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).getTime();

test("Leagues is listed in the sidebar and search when accounts are on", () => {
  assert.equal(LEAGUES_IN_NAV, true);
  assert.ok(visibleNav(LEAGUES_IN_NAV).some((p) => p.href === "/app/leagues"));
  assert.ok(!visibleNav(false).some((p) => p.href === "/app/leagues"));
  assert.ok(paletteResults("leag", true).some((r) => r.href === "/app/leagues"));
});

test("app and worker agree on every event name, funnel step and bucket", () => {
  // worker/src/events.ts EVENT_NAMES (not imported here: it pulls in Worker-only types) + usage.ts
  const server = new Set<string>(["trade_placed", "thesis_created", "time_machine_finished", "coach_asked", "feedback_sent", ...FEATURE_EVENTS, ...SIGNUP_METHOD_EVENTS]);
  for (const name of ANALYTICS_EVENTS) assert.ok(server.has(name), name);
  assert.deepEqual([...FUNNEL_STEPS], [...SERVER_STEPS]);
  assert.deepEqual([...RETURN_BUCKETS], [...SERVER_BUCKETS]);
});

test("Do Not Track and Global Privacy Control turn counting off", () => {
  assert.equal(privacySignalFrom({ globalPrivacyControl: true }), true);
  assert.equal(privacySignalFrom({ doNotTrack: "1" }), true);
  assert.equal(privacySignalFrom({ doNotTrack: "0" }), false);
  assert.equal(privacySignalFrom({ doNotTrack: null }, { doNotTrack: "1" }), true);
  assert.equal(privacySignalFrom({}), false);
  assert.equal(privacySignalFrom(undefined), false);
});

test("first-seen week is an ISO week; days-since buckets", () => {
  assert.equal(cohortWeek(at(2026, 12, 28)), "2026-W53");
  assert.equal(cohortWeek(at(2026, 12, 21)), "2026-W52");
  assert.equal(cohortWeek(at(2027, 1, 1)), "2026-W53");
  assert.equal(cohortWeek(at(2027, 1, 4)), "2027-W01");
  assert.equal(daysSince(at(2026, 12, 21, 23), at(2026, 12, 28, 1)), 7);
  assert.deepEqual([0, 1, 2, 6, 7, 13, 14, 29, 30, 400].map(returnBucket), ["d0", "d1", "d2-6", "d2-6", "d7-13", "d7-13", "d14-29", "d14-29", "d30+", "d30+"]);
});

test("one visit per local day; day-7 return counted once, only 7–13 days in", () => {
  const first = at(2026, 12, 21);
  const empty = { steps: [], pending: [], lastVisit: null };
  const d0 = visitPlan(empty, first, first);
  assert.deepEqual(d0.send, [{ name: "visit", cohort: "2026-W52", bucket: "d0" }]);
  assert.equal(visitPlan(d0.mem, first, first + 3_600_000).send.length, 0, "same day: nothing");
  const d7 = visitPlan(d0.mem, first, at(2026, 12, 28));
  assert.deepEqual(d7.send, [{ name: "visit", cohort: "2026-W52", bucket: "d7-13" }, { name: "funnel_day7_return" }]);
  assert.equal(localDay(at(2026, 12, 28)), "2026-12-28");
  const d8 = visitPlan(d7.mem, first, at(2026, 12, 29));
  assert.deepEqual(d8.send, [{ name: "visit", cohort: "2026-W52", bucket: "d7-13" }], "day-7 step only once");
  const late = visitPlan(empty, first, at(2027, 1, 20));
  assert.deepEqual(late.send, [{ name: "visit", cohort: "2026-W52", bucket: "d30+" }], "returning after day 13 isn't a day-7 return");
});

test("what gets sent never holds an ID or free text", () => {
  const { send } = visitPlan({ steps: [], pending: [], lastVisit: null }, at(2026, 12, 21), at(2026, 12, 28));
  for (const item of send) for (const [k, v] of Object.entries(item)) assert.ok(["name", "cohort", "bucket"].includes(k) && typeof v === "string" && v.length < 24);
  assert.equal(isSentiaKey(USAGE_KEY), true, "Delete data removes the device's funnel memory");
});
