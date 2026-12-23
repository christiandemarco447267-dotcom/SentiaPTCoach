// F51 (Dec 23, 2026): the weekly recap reaches at most ~120 people a weekend on Resend's free plan.
// The same names must not miss out every week, and the caps must be raisable without a code change.
import { describe, expect, it } from "vitest";
import { recapLimits, recapOrder, RECAP_PER_DAY, RECAP_PER_RUN } from "../src/recap";
import { makeEnv } from "./helpers";

describe("F51: weekly recap fairness and capacity", () => {
  const subs = Array.from({ length: 1000 }, (_, i) => `u_${String(i).padStart(4, "0")}`);
  const capacity = 120;

  it("whoever waited longest goes first: 1,000 people at 120 a weekend all get one within 9 weekends", () => {
    const got = new Set<string>();
    const last: Record<string, string> = {};
    const weeks = ["2026-12-26", "2027-01-02", "2027-01-09", "2027-01-16", "2027-01-23", "2027-01-30", "2027-02-06", "2027-02-13", "2027-02-20"];
    for (const week of weeks) {
      const sent = recapOrder(subs, week, last).slice(0, capacity);
      for (const u of sent) {
        got.add(u);
        last[u] = week;
      }
    }
    // Before the fix the list was sorted alphabetically: the same 120 every weekend (u_0000 … u_0119).
    expect(got.size).toBe(1000);
    expect(recapOrder(subs, "2026-12-26", {}).slice(0, capacity)).not.toEqual(subs.slice(0, capacity));
  });

  it("the order changes week to week even with no history", () => {
    const a = recapOrder(subs, "2026-12-26", {}).slice(0, capacity);
    const b = recapOrder(subs, "2027-01-02", {}).slice(0, capacity);
    expect(a.filter((u) => b.includes(u)).length).toBeLessThan(capacity / 2);
  });

  it("caps default to the free-plan values and can be raised with vars", () => {
    expect(recapLimits(makeEnv())).toMatchObject({ perRun: RECAP_PER_RUN, perDay: RECAP_PER_DAY });
    expect(recapLimits(makeEnv({ RECAP_PER_RUN: "50", RECAP_PER_DAY: "400" }))).toMatchObject({ perRun: 50, perDay: 400 });
  });
});
