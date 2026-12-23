// F51 (Dec 23, 2026): on Resend's free plan the weekly recap reached at most ~120 people a weekend; with
// Resend Pro (50,000/month) the caps allow ~8,000 a weekend. If the caps ever bind, the same names must not
// miss out every week, and the caps must be changeable without a code change.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  recapLimits,
  recapOrder,
  RECAP_CRON,
  RECAP_MAX_SUBSCRIBERS,
  RECAP_PER_DAY,
  RECAP_PER_MONTH,
  RECAP_PER_RUN,
  RECAP_RUNS_PER_DAY,
  RESEND_BATCH_MAX,
  RESEND_MONTHLY_QUOTA,
} from "../src/recap";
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

  it("caps default to the Resend Pro budget and can be changed with vars (within Resend's limits)", () => {
    expect(recapLimits(makeEnv())).toEqual({ perRun: RECAP_PER_RUN, perDay: RECAP_PER_DAY, perMonth: RECAP_PER_MONTH });
    expect(recapLimits(makeEnv({ RECAP_PER_RUN: "50", RECAP_PER_DAY: "400" }))).toMatchObject({ perRun: 50, perDay: 400 });
    // Never more than one Resend batch call (100) per run, nor more than the whole monthly quota.
    expect(recapLimits(makeEnv({ RECAP_PER_RUN: "500", RECAP_PER_DAY: "90000", RECAP_PER_MONTH: "90000" }))).toEqual({ perRun: 100, perDay: 50_000, perMonth: 50_000 });
  });

  it("Resend Pro (Dec 23, 2026): ~8,000 recaps a weekend, ≤ 40,000 a month, room left for transactional mail", () => {
    const { perRun, perDay, perMonth } = recapLimits(makeEnv());
    expect(perRun).toBeLessThanOrEqual(RESEND_BATCH_MAX);
    expect(perRun * RECAP_RUNS_PER_DAY).toBeGreaterThanOrEqual(perDay); // the runs can actually reach the daily budget
    expect(perDay * 2).toBeGreaterThanOrEqual(8_000); // Saturday + Sunday
    expect(perDay * 2 * 5).toBeLessThanOrEqual(perMonth); // a 5-weekend month isn't cut short by the monthly cap
    expect(RESEND_MONTHLY_QUOTA - perMonth).toBeGreaterThanOrEqual(10_000); // transactional mail keeps ≥ 10,000 a month
    expect(RECAP_MAX_SUBSCRIBERS).toBeGreaterThanOrEqual(perDay * 2);
    // RECAP_CRON fires every 2 minutes for 4 hours: 120 runs a day.
    expect(RECAP_CRON).toBe("*/2 13-16 * * SAT,SUN");
    expect(RECAP_RUNS_PER_DAY).toBe((60 / 2) * 4);
  });

  it("wrangler.toml sets the same caps and recap cron as the code", () => {
    const toml = readFileSync(path.resolve(__dirname, "..", "wrangler.toml"), "utf8");
    const v = (name: string) => toml.match(new RegExp(`^${name} = "(\\d+)"`, "m"))?.[1];
    expect(Number(v("RECAP_PER_RUN"))).toBe(RECAP_PER_RUN);
    expect(Number(v("RECAP_PER_DAY"))).toBe(RECAP_PER_DAY);
    expect(Number(v("RECAP_PER_MONTH"))).toBe(RECAP_PER_MONTH);
    expect(toml).toContain(`"${RECAP_CRON}"`);
  });
});
