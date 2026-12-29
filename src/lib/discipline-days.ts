// Daily Discipline Score snapshots (Dec 29, 2026). The score uses live market value, so it moves
// with spikes and dips that change exposure. One snapshot per New York market day is kept in
// achievements.scoreDays (optional, no schema version bump, syncs with the account like the other
// optional fields), capped at SCORE_DAYS_MAX. It powers the "Today: 60 → 57" line on the score card
// and the 30-day sparkline. Pure helpers, unit-tested in discipline-dec29.test.ts.
import { isMarketDate } from "./check-in";
import { DISCIPLINE_RULES, type DisciplineKey, type DisciplineScore } from "./discipline";
import { formatPercent } from "./format";
import type { AppState } from "./types";
import { normalizeSymbol } from "./validation";

/** d: market date, s: score, p: the five parts (thesis, sizing, diversification, biases, riskTools), tc/rc: coverage %, w: top weights (latest 2 days only). */
export type ScoreDay = { d: string; s: number; p: number[]; tc: number; rc: number; w?: { k: string; v: number }[] };

export const SCORE_DAYS_MAX = 90;
/** Weights kept per snapshot (largest positions), only on the newest two snapshots. */
export const SCORE_DAY_WEIGHTS = 12;
/** Within a day, a changed score is re-saved at most this often (keeps account saves light on price refreshes). */
export const SCORE_DAY_RESAVE_MS = 30 * 60_000;
export const SPARK_DAYS = 30;

const PART_ORDER: DisciplineKey[] = ["thesis", "sizing", "diversification", "biases", "riskTools"];
const r1 = (v: number) => Math.round(v * 10) / 10;

export function scoreDaysOf(state: Pick<AppState, "achievements">): ScoreDay[] {
  const list = (state.achievements as { scoreDays?: ScoreDay[] }).scoreDays;
  return Array.isArray(list) ? list : [];
}

export function scoreDayFrom(result: DisciplineScore, date: string): ScoreDay {
  const p = PART_ORDER.map((k) => r1(result.parts.find((x) => x.key === k)?.points ?? 0));
  const w = [...result.rows]
    .sort((a, b) => b.weightPct - a.weightPct)
    .slice(0, SCORE_DAY_WEIGHTS)
    .map((r) => ({ k: normalizeSymbol(r.symbol), v: Math.min(100, r1(r.weightPct)) }));
  return { d: date, s: result.score, p, tc: Math.round(result.coverage.thesisPct), rc: Math.round(result.coverage.riskPct), w };
}

/** Adds or replaces the snapshot for its date; oldest-first, capped, weights only on the newest two. */
export function withScoreDay(list: readonly ScoreDay[], day: ScoreDay): ScoreDay[] {
  const next = [...list.filter((x) => x.d !== day.d), day].sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0)).slice(-SCORE_DAYS_MAX);
  return next.map((x, i) => {
    if (i >= next.length - 2 || !x.w) return x;
    return { d: x.d, s: x.s, p: x.p, tc: x.tc, rc: x.rc };
  });
}

const sameDay = (a: ScoreDay, b: ScoreDay) => a.s === b.s && a.p.length === b.p.length && a.p.every((v, i) => v === b.p[i]);

/** Whether to save `day` now: market days only; the first snapshot of the day at once, a changed one at most every 30 minutes. */
export function shouldSaveScoreDay(list: readonly ScoreDay[], day: ScoreDay, lastSavedAt: number, now: number): boolean {
  if (!isMarketDate(day.d)) return false;
  const today = list.find((x) => x.d === day.d);
  if (!today) return true;
  if (sameDay(today, day)) return false;
  return now - lastSavedAt >= SCORE_DAY_RESAVE_MS;
}

export type TodayLine = { label: string; from: number; to: number; reason: string | null };

const WEEKDAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/**
 * "Today: 60 → 57" vs the last saved market day before today, with the main reason.
 * On a weekend or holiday it reads "Since Fri" and only shows when the score moved.
 */
export function todayLine(list: readonly ScoreDay[], today: string, result: DisciplineScore): TodayLine | null {
  const base = [...list].reverse().find((x) => x.d < today);
  if (!base) return null;
  const market = isMarketDate(today);
  if (!market && base.s === result.score) return null;
  const label = market ? "Today" : `Since ${WEEKDAY[new Date(`${base.d}T12:00:00Z`).getUTCDay()]}`;
  return { label, from: base.s, to: result.score, reason: dayReason(base, result) };
}

const pct0 = (v: number) => formatPercent(v, false, 0);

/** The main reason the score moved since a saved day (exposure changes, never gains or losses). */
export function dayReason(base: ScoreDay, result: DisciplineScore): string | null {
  const now = PART_ORDER.map((k) => result.parts.find((x) => x.key === k)?.points ?? 0);
  const moves = PART_ORDER.map((k, i) => ({ k, d: r1((now[i] ?? 0) - (base.p[i] ?? 0)) })).filter((m) => Math.abs(m.d) >= 0.1);
  if (!moves.length) return null;
  const top = moves.sort((a, b) => Math.abs(b.d) - Math.abs(a.d))[0];
  if (!top) return null;
  const cap = DISCIPLINE_RULES.maxPositionPct;
  const was = new Map((base.w ?? []).map((x) => [x.k, x.v]));
  // The holding whose portfolio share moved most since then.
  const movers = result.rows
    .map((r) => ({ r, before: was.get(normalizeSymbol(r.symbol)), d: r.weightPct - (was.get(normalizeSymbol(r.symbol)) ?? r.weightPct) }))
    .filter((m) => m.before !== undefined)
    .sort((a, b) => Math.abs(b.d) - Math.abs(a.d));
  const mover = movers[0] && Math.abs(movers[0].d) >= 0.5 ? movers[0] : undefined;
  switch (top.k) {
    case "sizing": {
      if (top.d < 0) {
        const over = movers.find((m) => !m.r.sizeOk && m.d > 0) ?? movers.find((m) => !m.r.sizeOk);
        if (over) return `${over.r.symbol} ${over.d > 0.05 ? "rose" : "is"} to ${pct0(over.r.weightPct)} of your portfolio, above the ${cap}% sizing guide.`;
        return `A position is over the ${cap}% sizing guide.`;
      }
      const back = movers.find((m) => (m.before ?? 0) > cap && m.d < 0);
      if (back) return `${back.r.symbol} fell to ${pct0(back.r.weightPct)} of your portfolio, ${back.r.sizeOk ? "back within" : "closer to"} the ${cap}% sizing guide.`;
      return `Your positions are closer to the ${cap}% sizing guide.`;
    }
    case "thesis":
      return `Theses now cover ${pct0(result.coverage.thesisPct)} of your invested $ (was ${pct0(base.tc)})${mover ? `; ${mover.r.symbol} ${mover.d > 0 ? "grew" : "shrank"} to ${pct0(mover.r.weightPct)} of your portfolio` : ""}.`;
    case "riskTools":
      return `Alerts and stops now cover ${pct0(result.coverage.riskPct)} of your invested $ (was ${pct0(base.rc)})${mover ? `; ${mover.r.symbol} ${mover.d > 0 ? "grew" : "shrank"} to ${pct0(mover.r.weightPct)} of your portfolio` : ""}.`;
    case "diversification":
      return top.d < 0
        ? `Your money is less evenly spread${mover && mover.d > 0 ? `: ${mover.r.symbol} grew to ${pct0(mover.r.weightPct)} of your portfolio` : ""}.`
        : `Your money is more evenly spread${mover && mover.d < 0 ? `: ${mover.r.symbol} shrank to ${pct0(mover.r.weightPct)} of your portfolio` : ""}.`;
    case "biases":
      return top.d < 0 ? "A new bias flag in the last 30 days." : "An older bias flag left the 30-day window.";
  }
  return null;
}

/** Up to the last 30 saved scores, with today's live score in place of today's snapshot. */
export function sparkPoints(list: readonly ScoreDay[], today: string, live: number | null): { d: string; s: number }[] {
  const pts = list.filter((x) => x.d !== today).map((x) => ({ d: x.d, s: x.s }));
  if (live !== null && isMarketDate(today)) pts.push({ d: today, s: live });
  return pts.slice(-SPARK_DAYS);
}
