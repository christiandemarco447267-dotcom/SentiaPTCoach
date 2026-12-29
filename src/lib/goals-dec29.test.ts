// Dec 29, 2026 (evening): over-cash Discipline preview, Discipline Score goals + weekly trend, and the
// league leaderboard sort toggle.
import assert from "node:assert/strict";
import { test } from "node:test";
import { buyCost, cashShortText, maxSharesFor, previewDiscipline, type HypoTrade } from "./discipline-preview";
import type { ScoreDay } from "./discipline-days";
import { allFaqEntries, faqPlainText } from "./faq";
import { rankLeague, type LeagueMember } from "./leagues";
import { fillPrice, maxShares } from "./order-size";
import { summarizePortfolio } from "./portfolio";
import { goalLine, goalStreak, parseScoreGoal, SCORE_GOAL_DEFAULT, scoreGoalOf, weekScoreTrend, weekTrendText } from "./score-goal";
import { createInitialState, parseStoredState, setScoreGoal } from "./storage";
import type { AppState, Holding, Quote } from "./types";
import { must } from "./test-must";

/** must() for a value that may be null (previewDiscipline returns null for no trades). */
const nn = <T,>(v: T | null | undefined, what: string): T => must(v ?? undefined, what);

const NOW = Date.parse("2026-12-29T15:00:00Z");
const ISO = new Date(NOW - 86_400_000 * 60).toISOString();
const q = (symbol: string, price: number): Quote => ({ symbol, price, previousClose: price, changePercent: 0, source: "demo" });
let n = 0;
const id = () => `00000000-0000-4000-8000-${String(200000000000 + ++n)}`;

function account(cash: number, list: { symbol: string; shares: number; cost: number }[]): AppState {
  const base = createInitialState();
  const holdings: Holding[] = list.map((h) => ({ id: id(), symbol: h.symbol, name: h.symbol, shares: h.shares, avgCost: h.cost, createdAt: ISO, updatedAt: ISO }));
  return { ...base, cash, holdings, theses: [], alerts: [], orders: [], transactions: [] };
}
const summ = (s: AppState) => summarizePortfolio(s, s.holdings.map((h) => q(h.symbol, h.avgCost)));

// ---- 1. Over-cash preview ---------------------------------------------------------------

test("preview: a buy bigger than the cash shows a shortfall with the Max-button size, never a weight over 100%", () => {
  const s = account(10_000, [{ symbol: "VTI", shares: 10, cost: 350 }]);
  const buy: HypoTrade = { side: "buy", symbol: "VTI", shares: 40, price: 350 };
  const p = nn(previewDiscipline(s, summ(s), [buy], NOW), "preview");
  assert.equal(p.short.length, 1);
  const short = must(p.short[0], "short");
  assert.equal(short.maxShares, 28); // 10,000 / 350 = 28.57
  assert.equal(short.maxShares, maxShares({ side: "buy", cash: 10_000, price: 350, costs: null, held: 10 }).shares);
  assert.equal(short.maxCost, 9_800);
  assert.equal(cashShortText(short, false), "Not enough cash — max 28 shares");
  assert.equal(cashShortText(short, true), "Not enough cash — max $9,800.00 (28 shares)");
  // The over-cash buy is left out: no row can read more than 100%.
  for (const r of p.result.rows) assert.ok(r.weightPct <= 100 + 1e-9, `${r.symbol} ${r.weightPct}`);
  assert.equal(p.after, p.before);
  assert.doesNotMatch(p.reason ?? "", /1\d\d%/);
});

test("preview: the shortfall uses Realistic slippage + commission exactly like Max", () => {
  const costs = { fee: 4.95, slippagePct: 0.05 };
  const s = account(5_000, []);
  const fill = fillPrice(101.37, "buy", costs);
  const p = nn(previewDiscipline(s, summ(s), [{ side: "buy", symbol: "AAPL", shares: 60, price: 101.37, fill, fee: costs.fee }], NOW), "preview");
  const short = must(p.short[0], "short");
  const m = maxShares({ side: "buy", cash: 5_000, price: 101.37, costs, held: 0 });
  assert.equal(short.maxShares, m.shares);
  assert.ok(buyCost(short.maxShares, fill, costs.fee) <= 5_000);
  assert.ok(buyCost(short.maxShares + 1, fill, costs.fee) > 5_000);
  // Exactly the cash: fits, no shortfall.
  const exact = nn(previewDiscipline(account(1_000, []), summ(account(1_000, [])), [{ side: "buy", symbol: "AAPL", shares: 10, price: 100 }], NOW), "exact");
  assert.equal(exact.short.length, 0);
  assert.equal(maxSharesFor(0, 100), 0);
  assert.equal(maxSharesFor(99.99, 100), 0);
});

test("preview: not enough for one share, and limit / stop buys never count as a shortfall", () => {
  const s = account(50, []);
  const p = nn(previewDiscipline(s, summ(s), [{ side: "buy", symbol: "MSFT", shares: 1, price: 400 }], NOW), "preview");
  const short = must(p.short[0], "short");
  assert.equal(short.maxShares, 0);
  assert.equal(cashShortText(short, false), "Not enough cash for one share of MSFT ($50.00 cash left)");
  const lim = nn(previewDiscipline(s, summ(s), [{ side: "buy", symbol: "MSFT", shares: 5, price: 400, kind: "limit" }], NOW), "limit");
  assert.equal(lim.short.length, 0);
});

test("basket preview: cash after earlier lines (sells first, then buys in order)", () => {
  const s = account(1_000, [{ symbol: "KO", shares: 10, cost: 60 }]);
  const trades: HypoTrade[] = [
    { side: "buy", symbol: "AAPL", shares: 5, price: 100, ref: "a" }, // 500 → 1,100 left after the sell
    { side: "buy", symbol: "MSFT", shares: 4, price: 300, ref: "b" }, // 1,200 > 1,100 left → max 3
    { side: "sell", symbol: "KO", shares: 10, price: 60, ref: "c" }, // +600, placed first
    { side: "buy", symbol: "XOM", shares: 4, price: 100, ref: "d" }, // 400 ≤ 1,100 (MSFT left out) → fits
  ];
  const p = nn(previewDiscipline(s, summ(s), trades, NOW), "preview");
  assert.deepEqual(
    p.short.map((x) => [x.ref, x.cashLeft, x.maxShares]),
    [["b", 1_100, 3]],
  );
  // A commission on a sell lowers the cash that funds later buys.
  const fee = nn(previewDiscipline(s, summ(s), [{ side: "sell", symbol: "KO", shares: 10, price: 60, fee: 5 }, { side: "buy", symbol: "AAPL", shares: 16, price: 100, fee: 5 }], NOW), "fee");
  assert.equal(must(fee.short[0], "short").maxShares, 15); // 1,595 cash: 15 × 100 + 5 = 1,505
});

// ---- 2. Score goals -----------------------------------------------------------------------

const day = (d: string, s: number): ScoreDay => ({ d, s, p: [s / 5, s / 5, s / 5, s / 5, s / 5].map((v) => Math.min(20, v)), tc: 0, rc: 0 });

test("goal streak: market days in a row at or above the goal; weekends and holidays don't break it", () => {
  // Mon Dec 21 … Tue Dec 29, 2026. Dec 25 (Fri) is an NYSE holiday, Dec 26–27 a weekend.
  const list = [day("2026-12-21", 70), day("2026-12-22", 82), day("2026-12-23", 85), day("2026-12-24", 80), day("2026-12-28", 81)];
  assert.equal(goalStreak(list, "2026-12-29", 83, 80), 5); // today + 28 + 24 + 23 + 22 (21 was 70)
  // Today below the goal doesn't break it yet: counts through Monday.
  assert.equal(goalStreak(list, "2026-12-29", 75, 80), 4);
  // On Saturday the live score doesn't count; Friday Dec 25 is a holiday.
  assert.equal(goalStreak(list, "2026-12-26", 50, 80), 3); // Sat: back to Thu 24, 23, 22
  assert.equal(goalStreak(list, "2026-12-28", null, 80), 4); // Mon 28, Thu 24 (Fri 25 holiday), 23, 22
  // A missed market day (no saved score) ends it (Wed 23 missing); today with no score yet doesn't.
  assert.equal(goalStreak([day("2026-12-22", 90), day("2026-12-24", 90)], "2026-12-28", null, 80), 1);
  assert.equal(goalStreak([day("2026-12-22", 90), day("2026-12-24", 90)], "2026-12-24", 90, 80), 1);
  const l = goalLine(list, "2026-12-29", 83, 80);
  assert.equal(l.text, "5 market days in a row at or above 80");
  assert.equal(goalLine([], "2026-12-29", 76, 80).text, "4 points to go");
  assert.equal(goalLine([], "2026-12-29", 80, 80).text, "1 market day in a row at or above 80");
});

test("goal: parse, default, store and sync (optional achievements.scoreGoal, no schema bump)", () => {
  assert.equal(SCORE_GOAL_DEFAULT, 80);
  assert.deepEqual(parseScoreGoal(" 85 "), { goal: 85 });
  assert.ok("error" in parseScoreGoal("49"));
  assert.ok("error" in parseScoreGoal("101"));
  assert.ok("error" in parseScoreGoal("80.5"));
  assert.ok("error" in parseScoreGoal(""));
  const s0 = createInitialState();
  assert.equal(scoreGoalOf(s0), null, "no goal = off");
  const s1 = setScoreGoal(s0, 85);
  assert.equal(scoreGoalOf(s1), 85);
  assert.equal(s1.version, s0.version);
  const back = nn(parseStoredState(JSON.stringify(s1)), "round trip");
  assert.equal(back.achievements.scoreGoal, 85);
  const off = setScoreGoal(s1, null);
  assert.equal(scoreGoalOf(off), null);
  assert.ok(!("scoreGoal" in off.achievements));
  assert.throws(() => setScoreGoal(s0, 120));
  // A bad value from an edited save is rejected by the schema (the rest of the account still loads elsewhere).
  assert.equal(scoreGoalOf({ achievements: { disciplineMilestone: null, scoreGoal: 30 } } as unknown as AppState), null);
});

test("weekly trend: start → end, low/high and whether the goal was met", () => {
  const list = [day("2026-12-18", 60), day("2026-12-21", 72), day("2026-12-22", 70), day("2026-12-23", 83), day("2026-12-24", 81)];
  const t = nn(weekScoreTrend(list, "2026-12-21", 80), "trend");
  assert.deepEqual([t.start, t.end, t.min, t.max, t.days, t.metDays, t.met], [72, 81, 70, 83, 4, 2, false]);
  assert.deepEqual(weekTrendText(t), { trend: "72 → 81 (low 70, high 83)", goal: "Goal 80: met 2 of 4 days" });
  const met = nn(weekScoreTrend(list, "2026-12-21", 70), "met");
  assert.equal(met.met, true);
  assert.equal(weekTrendText(met).goal, "Goal 70: met every day (4 of 4)");
  const none = nn(weekScoreTrend(list, "2026-12-21", null), "no goal");
  assert.equal(none.met, null);
  assert.equal(weekTrendText(none).goal, null);
  // This week so far: today's live score replaces today's snapshot.
  const live = nn(weekScoreTrend([day("2026-12-28", 75), day("2026-12-29", 60)], "2026-12-28", 80, "2026-12-29", 82), "live");
  assert.deepEqual([live.start, live.end, live.metDays], [75, 82, 1]);
  assert.equal(weekScoreTrend(list, "2027-01-04", 80), null);
});

// ---- 3. League sort toggle ------------------------------------------------------------------

test("league: default ranking unchanged (Discipline first); Sort: Return ranks by 30-day return", () => {
  const m = (uid: string, disciplineScore: number, monthlyReturnPct: number | null): LeagueMember => ({ uid, displayName: uid, disciplineScore, monthlyReturnPct });
  const members = [m("ana", 90, 1), m("ben", 70, 12), m("cy", 80, null), m("dee", 70, 12)];
  assert.deepEqual(rankLeague(members).map((x) => `${x.rank}${x.uid}`), ["1ana", "2cy", "3ben", "3dee"]);
  assert.deepEqual(rankLeague(members, "discipline").map((x) => x.uid), rankLeague(members).map((x) => x.uid));
  assert.deepEqual(rankLeague(members, "return").map((x) => `${x.rank}${x.uid}`), ["1ben", "1dee", "3ana", "4cy"]);
});

test("FAQ: score goal, over-cash preview and league sort are documented", () => {
  const all = allFaqEntries().map((e) => faqPlainText(e.a)).join("\n");
  assert.match(all, /Set a score goal/);
  assert.match(all, /from 50 to 100 \(80 is suggested\)/);
  assert.match(all, /Not enough cash — max N shares/);
  assert.match(all, /Sort: Return/);
  assert.match(all, /score trend/);
});
