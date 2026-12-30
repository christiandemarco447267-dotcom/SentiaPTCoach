// Dec 29, 2026 bug scan: guards for the 2026 → 2027 rollover. Jan 1, 2027 is an NYSE holiday (Friday),
// Dec 28, 2026 – Jan 3, 2027 is ISO week 2026-W53, and streaks / weekly cards must carry across the year.
import assert from "node:assert/strict";
import { test } from "node:test";
import { cohortWeek } from "./analytics";
import { isMarketDate, nextMarketDate, planStreak, previousMarketDate, type CheckIn } from "./check-in";
import { goalStreak } from "./score-goal";
import type { ScoreDay } from "./discipline-days";
import { weekKey, weekLabel, weekRange } from "./report-card";
import { sessionFromClock } from "./market-calendar";

const local = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).getTime();
const day = (d: string, s: number): ScoreDay => ({ d, s, p: [], tc: 0, rc: 0 });
const yes = (date: string): CheckIn => ({ date, followed: true, at: `${date}T21:00:00.000Z` });

test("market days around New Year 2027: Jan 1 closed, Dec 31 open all day", () => {
  assert.equal(isMarketDate("2027-01-01"), false);
  assert.equal(isMarketDate("2026-12-31"), true);
  assert.equal(previousMarketDate("2027-01-04"), "2026-12-31");
  assert.equal(nextMarketDate("2026-12-31"), "2027-01-04");
  // 11 AM ET on Dec 31, 2026 (16:00 UTC) is a normal open session; Jan 1 at the same time is closed.
  assert.equal(sessionFromClock(new Date(Date.UTC(2026, 11, 31, 16))), "open");
  assert.equal(sessionFromClock(new Date(Date.UTC(2027, 0, 1, 16))), "closed");
});

test("ISO cohort week: Dec 31, 2026 and Jan 3, 2027 are 2026-W53; Jan 4, 2027 is 2027-W01", () => {
  assert.equal(cohortWeek(local(2026, 12, 31)), "2026-W53");
  assert.equal(cohortWeek(local(2027, 1, 3)), "2026-W53");
  assert.equal(cohortWeek(local(2027, 1, 4)), "2027-W01");
});

test("weekly report-card week spans the new year by Monday date", () => {
  assert.equal(weekKey(local(2027, 1, 1)), "2026-12-28");
  assert.equal(weekKey(local(2027, 1, 3, 23)), "2026-12-28");
  assert.equal(weekKey(local(2027, 1, 4, 0)), "2027-01-04");
  const r = weekRange("2026-12-28");
  assert.equal(r.end - r.start, 7 * 86_400_000);
  assert.equal(weekLabel("2026-12-28"), "Dec 28 – Jan 3");
});

test("plan streak and score-goal streak carry from Dec 31, 2026 across the Jan 1 holiday", () => {
  const checkIns = ["2026-12-29", "2026-12-30", "2026-12-31", "2027-01-04"].map(yes);
  // Jan 4, 2027 at 6 PM ET (23:00 UTC), after the check-in.
  assert.equal(planStreak(checkIns, Date.UTC(2027, 0, 4, 23)), 4);
  const scores = [day("2026-12-29", 82), day("2026-12-30", 85), day("2026-12-31", 81)];
  assert.equal(goalStreak(scores, "2027-01-04", 90, 80), 4);
  assert.equal(goalStreak(scores, "2027-01-01", null, 80), 3); // the holiday doesn't break it
});
