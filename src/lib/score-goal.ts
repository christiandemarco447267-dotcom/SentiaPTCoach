// Discipline Score goals (Dec 29, 2026). The user picks a target score (50–100, 80 suggested); the
// score card shows how many market days in a row the saved daily score (achievements.scoreDays) was at
// or above it, and the weekly report card shows the week's score trend and whether the goal was met.
// Stored as achievements.scoreGoal (optional, no schema version bump, syncs with the account). No goal
// set = the feature is off. Pure helpers, unit-tested in score-goal-dec29.test.ts.
//
// Streak rules: weekends and NYSE holidays are skipped (they never break it). Today counts as soon as
// the live score is at or above the goal; a lower score today doesn't break it until the day is over
// (its last saved snapshot decides). A market day with no saved score (Sentia wasn't opened) or a score
// below the goal ends the streak.
import { isMarketDate, previousMarketDate } from "./check-in";
import type { ScoreDay } from "./discipline-days";
import type { AppState } from "./types";

export const SCORE_GOAL_MIN = 50;
export const SCORE_GOAL_MAX = 100;
export const SCORE_GOAL_DEFAULT = 80;

export function isScoreGoal(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= SCORE_GOAL_MIN && v <= SCORE_GOAL_MAX;
}

/** The goal, or null when none is set (or a bad value came in from an old/edited save). */
export function scoreGoalOf(state: Pick<AppState, "achievements">): number | null {
  const v = (state.achievements as { scoreGoal?: unknown }).scoreGoal;
  return isScoreGoal(v) ? v : null;
}

/** Parses what was typed in the goal field: a whole number 50–100, else an error message. */
export function parseScoreGoal(raw: string): { goal: number } | { error: string } {
  const t = raw.trim();
  if (!/^\d{1,3}$/.test(t)) return { error: `Enter a whole number from ${SCORE_GOAL_MIN} to ${SCORE_GOAL_MAX}.` };
  const n = Number(t);
  if (!isScoreGoal(n)) return { error: `Pick a goal from ${SCORE_GOAL_MIN} to ${SCORE_GOAL_MAX}.` };
  return { goal: n };
}

/** Saved scores by date, with today's live score in place of today's snapshot (market days only). */
function scoresByDate(list: readonly ScoreDay[], today: string, live: number | null): Map<string, number> {
  const m = new Map(list.map((x) => [x.d, x.s]));
  if (live !== null && isMarketDate(today)) m.set(today, live);
  return m;
}

/** Market days in a row at or above `goal`, counted back from today (see the rules above). */
export function goalStreak(list: readonly ScoreDay[], today: string, live: number | null, goal: number): number {
  const by = scoresByDate(list, today, live);
  const todayScore = by.get(today);
  let d = isMarketDate(today) && todayScore !== undefined && todayScore >= goal ? today : previousMarketDate(today);
  let streak = 0;
  for (let i = 0; i <= by.size; i += 1) {
    const s = by.get(d);
    if (s === undefined || s < goal) break;
    streak += 1;
    d = previousMarketDate(d);
  }
  return streak;
}

export type GoalLine = { goal: number; streak: number; atGoal: boolean; text: string };

/** "Goal 80 · 3 market days in a row at or above" for the score card. */
export function goalLine(list: readonly ScoreDay[], today: string, live: number | null, goal: number): GoalLine {
  const streak = goalStreak(list, today, live, goal);
  const atGoal = live !== null && live >= goal;
  const days = `${streak} market day${streak === 1 ? "" : "s"}`;
  const text =
    streak > 0
      ? `${days} in a row at or above ${goal}`
      : atGoal
        ? `At or above ${goal} now`
        : live !== null
          ? `${goal - live} point${goal - live === 1 ? "" : "s"} to go`
          : "No streak yet";
  return { goal, streak, atGoal, text };
}

export type WeekTrend = {
  /** First and last saved score of the week. */
  start: number;
  end: number;
  min: number;
  max: number;
  /** Market days with a saved score this week. */
  days: number;
  /** Goal (when set) and how many of those days were at or above it. */
  goal: number | null;
  metDays: number;
  /** Every saved day at or above the goal (null with no goal). */
  met: boolean | null;
};

/** Add `n` calendar days to a YYYY-MM-DD date. */
function addDays(date: string, n: number): string {
  return new Date(Date.parse(`${date}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

/**
 * The week's Discipline Score trend for the report card: the saved market-day scores from Monday
 * `week` through Sunday (today's live score in place of today's snapshot). Null when no day is saved.
 */
export function weekScoreTrend(list: readonly ScoreDay[], week: string, goal: number | null, today?: string, live?: number | null): WeekTrend | null {
  const end = addDays(week, 7);
  const by = scoresByDate(list, today ?? "", live ?? null);
  const days = [...by.entries()].filter(([d]) => d >= week && d < end && isMarketDate(d)).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const first = days[0];
  const last = days[days.length - 1];
  if (!first || !last) return null;
  const scores = days.map(([, s]) => s);
  const metDays = goal === null ? 0 : scores.filter((s) => s >= goal).length;
  return {
    start: first[1],
    end: last[1],
    min: Math.min(...scores),
    max: Math.max(...scores),
    days: days.length,
    goal,
    metDays,
    met: goal === null ? null : metDays === days.length,
  };
}

/** "Discipline Score 72 → 81 (low 70, high 83) · Goal 80: met 3 of 5 days" */
export function weekTrendText(t: WeekTrend): { trend: string; goal: string | null } {
  const range = t.days > 1 ? ` (low ${t.min}, high ${t.max})` : "";
  const trend = t.days > 1 ? `${t.start} → ${t.end}${range}` : `${t.end} (1 market day saved)`;
  if (t.goal === null) return { trend, goal: null };
  const goal = t.met ? `Goal ${t.goal}: met every day (${t.days} of ${t.days})` : `Goal ${t.goal}: met ${t.metDays} of ${t.days} day${t.days === 1 ? "" : "s"}`;
  return { trend, goal };
}
