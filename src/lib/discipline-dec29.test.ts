// Dec 29, 2026: granular Discipline Score (by stock, dollar-weighted, live market value), live
// trade preview and daily snapshots.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { addAlert } from "./alerts";
import { apportion, disciplineScore, partsSum, reconcileParts, type DisciplineScore } from "./discipline";
import { previewDiscipline } from "./discipline-preview";
import { dayReason, scoreDayFrom, SCORE_DAYS_MAX, shouldSaveScoreDay, sparkPoints, todayLine, withScoreDay, type ScoreDay } from "./discipline-days";
import { summarizePortfolio } from "./portfolio";
import { addThesis, buy, createInitialState } from "./storage";
import type { AppState, Holding, Quote } from "./types";
import { must } from "./test-must";
import { allFaqEntries } from "./faq";

const NOW = Date.parse("2026-12-29T15:00:00Z");
const ISO = new Date(NOW - 86_400_000 * 60).toISOString();
const q = (symbol: string, price: number): Quote => ({ symbol, price, previousClose: price, changePercent: 0, source: "demo" });
const part = (r: DisciplineScore, k: string) => must(r.parts.find((p) => p.key === k), k);

let n = 0;
const id = () => `00000000-0000-4000-8000-${String(100000000000 + ++n)}`;

/** A clean account: cash + holdings (symbol, shares, cost), optional thesis per symbol, no trades in the bias window. */
function account(cash: number, list: { symbol: string; shares: number; cost: number; thesis?: boolean }[]): AppState {
  const base = createInitialState();
  const theses = list.filter((h) => h.thesis).map((h) => ({ id: id(), symbol: h.symbol, title: "t", rationale: "r", risks: "", conviction: 3, createdAt: ISO, updatedAt: ISO }));
  const holdings: Holding[] = list.map((h) => ({
    id: id(),
    symbol: h.symbol,
    name: h.symbol,
    shares: h.shares,
    avgCost: h.cost,
    thesisId: theses.find((t) => t.symbol === h.symbol)?.id,
    createdAt: ISO,
    updatedAt: ISO,
  }));
  return { ...base, cash, holdings, theses, alerts: [], orders: [], transactions: [] };
}
const score = (s: AppState, prices: Record<string, number> = {}) =>
  disciplineScore(s, summarizePortfolio(s, s.holdings.filter((h) => prices[h.symbol] !== -1).map((h) => q(h.symbol, prices[h.symbol] ?? h.avgCost))), NOW);

test("dollar weighting: thesis and alerts coverage are the share of invested $, not the holding count", () => {
  // 9 holdings; the 3 with theses hold 34% of the invested $.
  const list = [
    { symbol: "AAPL", shares: 10, cost: 17, thesis: true },
    { symbol: "MSFT", shares: 10, cost: 9, thesis: true },
    { symbol: "JPM", shares: 10, cost: 8, thesis: true },
    ...["NVDA", "XOM", "KO", "PFE", "CAT", "HD"].map((symbol) => ({ symbol, shares: 10, cost: 11 })),
  ];
  const s = account(0, list);
  const r = score(s);
  assert.equal(part(r, "thesis").points, 6.8); // 20 × 340/1000
  assert.equal(part(r, "thesis").detail, "Theses cover 34% of your invested $ (3 of 9 holdings).");
  assert.equal(Math.round(r.coverage.thesisPct), 34);
  // An alert on the biggest uncovered position covers its dollar share.
  const guarded = score(addAlert(s, { symbol: "NVDA", direction: "below", price: 5 }));
  assert.equal(part(guarded, "riskTools").points, 2.2); // 110/1000 × 20
  assert.match(part(guarded, "riskTools").detail, /cover 11% of your invested \$ \(1 of 9 holdings\)/);
});

test("per-stock rows reconcile exactly with every part and the total", () => {
  const s = addAlert(
    account(2_000, [
      { symbol: "NVDA", shares: 7, cost: 1000, thesis: true },
      { symbol: "TSLA", shares: 3, cost: 333.33 },
      { symbol: "KO", shares: 17, cost: 61.7 },
      { symbol: "VTI", shares: 1.5, cost: 270.1, thesis: true },
    ]),
    { symbol: "KO", direction: "below", price: 50 },
  );
  const r = score(s);
  for (const p of reconcileParts(r)) {
    const recomputed = Math.round((p.max - p.stockLost - p.accountLost) * 10) / 10;
    assert.equal(recomputed, p.points, `${p.label}: ${p.max} − ${p.stockLost} − ${p.accountLost} = ${p.points}`);
  }
  const lost = r.rows.reduce((t, row) => t + row.lostTotal, 0) + r.account.diversification + r.account.biases;
  assert.equal(Math.round((100 - lost) * 10) / 10, partsSum(r));
  assert.equal(Math.round(partsSum(r)), r.score);
  // Rows are sorted by points lost, most first, and NVDA (70% of the portfolio) is oversized.
  for (let i = 1; i < r.rows.length; i += 1) assert.ok(must(r.rows[i - 1]).lostTotal >= must(r.rows[i]).lostTotal);
  const nvda = must(r.rows.find((x) => x.symbol === "NVDA"));
  assert.equal(nvda.sizeOk, false);
  assert.ok(nvda.lost.sizing > 0);
  assert.equal(nvda.thesis, true);
  const ko = must(r.rows.find((x) => x.symbol === "KO"));
  assert.equal(ko.guarded, true);
  assert.equal(ko.lost.riskTools, 0);
});

test("apportion keeps 0.1 rounding exact", () => {
  assert.deepEqual(apportion([1, 1, 1], 1), [0.4, 0.3, 0.3]);
  assert.equal(apportion([0.333, 0.333, 0.334], 13.2).reduce((a, b) => a + b, 0).toFixed(1), "13.2");
  assert.deepEqual(apportion([0, 0], 5), [0, 0]);
  assert.deepEqual(apportion([1, 2], 0), [0, 0]);
});

test("price moves change exposure, so the score moves; gains and losses themselves never count", () => {
  const s = account(2_000, [
    { symbol: "NVDA", shares: 10, cost: 200, thesis: true },
    { symbol: "KO", shares: 40, cost: 50, thesis: true },
    { symbol: "XOM", shares: 20, cost: 100, thesis: true },
    { symbol: "VTI", shares: 10, cost: 200, thesis: true },
  ]);
  const flat = score(s);
  assert.equal(part(flat, "sizing").points, 20); // NVDA 2,000 of 10,000 = 20%
  // NVDA spikes 60%: 3,200 of 11,200 = 28.6% → over the 20% guide → Position sizing drops.
  const spike = score(s, { NVDA: 320 });
  assert.ok(part(spike, "sizing").points < 20);
  assert.ok(spike.score < flat.score);
  assert.equal(must(spike.rows.find((r) => r.symbol === "NVDA")).sizeOk, false);
  // A dip in an uncovered holding shrinks its weight, so coverage goes up.
  const t = account(0, [
    { symbol: "AAPL", shares: 10, cost: 100, thesis: true },
    { symbol: "TSLA", shares: 10, cost: 100 },
  ]);
  assert.equal(part(score(t), "thesis").points, 10);
  assert.ok(part(score(t, { TSLA: 50 }), "thesis").points > 10);
  // Same weights with a big paper gain vs a big paper loss: same score (only exposure counts).
  const gain = account(1_000, [{ symbol: "KO", shares: 10, cost: 10, thesis: true }, { symbol: "XOM", shares: 10, cost: 10 }]);
  const loss = account(1_000, [{ symbol: "KO", shares: 10, cost: 500, thesis: true }, { symbol: "XOM", shares: 10, cost: 500 }]);
  assert.equal(score(gain, { KO: 100, XOM: 100 }).score, score(loss, { KO: 100, XOM: 100 }).score);
});

test("diversification is by value: one giant position counts as little spread", () => {
  const even = account(0, ["AAPL", "JPM", "XOM", "KO", "PFE"].map((symbol) => ({ symbol, shares: 10, cost: 100 })));
  const skew = account(0, [{ symbol: "AAPL", shares: 96, cost: 100 }, ...["JPM", "XOM", "KO", "PFE"].map((symbol) => ({ symbol, shares: 1, cost: 100 }))]);
  assert.ok(part(score(skew), "diversification").points < part(score(even), "diversification").points);
  assert.match(part(score(skew), "diversification").detail, /By value, that spreads like 1\.\d equal-sized holdings/);
  assert.equal(score(skew).account.diversification, Math.round((20 - part(score(skew), "diversification").points) * 10) / 10);
});

test("edge cases: 0 holdings, all cash, fractional shares, missing price", () => {
  const empty = score(account(10_000, []));
  assert.equal(empty.rows.length, 0);
  assert.equal(part(empty, "thesis").points, 20);
  assert.equal(part(empty, "riskTools").points, 20);
  assert.equal(part(empty, "diversification").points, 0);
  assert.equal(empty.score, 80);
  for (const p of reconcileParts(empty)) assert.equal(Math.round((p.max - p.stockLost - p.accountLost) * 10) / 10, p.points);
  // No cash at all, fractional shares.
  const frac = score(account(0, [{ symbol: "AAPL", shares: 0.25, cost: 200, thesis: true }, { symbol: "BRK.B", shares: 0.125, cost: 400 }]));
  assert.equal(part(frac, "thesis").points, 10);
  assert.ok(frac.score >= 0 && frac.score <= 100);
  // Missing price: valued at cost and flagged on the row.
  const s = account(0, [{ symbol: "AAPL", shares: 10, cost: 100, thesis: true }, { symbol: "ZZZZ", shares: 10, cost: 100 }]);
  const r = score(s, { ZZZZ: -1 });
  const z = must(r.rows.find((x) => x.symbol === "ZZZZ"));
  assert.equal(z.hasQuote, false);
  assert.equal(z.investedPct, 50);
  // Every price at 0: equal weights, no NaN.
  const zero = score(account(0, [{ symbol: "AAPL", shares: 10, cost: 0.0001 }]), { AAPL: 0 });
  assert.ok(Number.isFinite(zero.score));
});

test("preview: a new buy without a thesis or stop lowers the score, with a reason and how to keep it", () => {
  const s = addAlert(
    account(5_000, [
      { symbol: "KO", shares: 20, cost: 100, thesis: true },
      { symbol: "XOM", shares: 20, cost: 100, thesis: true },
      { symbol: "VTI", shares: 10, cost: 200, thesis: true },
    ]),
    { symbol: "KO", direction: "below", price: 50 },
  );
  const sum = summarizePortfolio(s, s.holdings.map((h) => q(h.symbol, h.avgCost)));
  const p = must(previewDiscipline(s, sum, [{ side: "buy", symbol: "NVDA", shares: 10, price: 150, planned: true }], NOW) ?? undefined);
  assert.equal(p.before, disciplineScore(s, sum, NOW).score);
  assert.ok(p.after < p.before, `${p.before} → ${p.after}`);
  assert.equal(p.reason, "new holding without a thesis or stop");
  assert.match(p.keepHint ?? "", /NVDA.*to keep \d+\./);
  assert.equal(p.fixSymbol, "NVDA");
  // A thesis already written for the ticker is picked up by the buy, like buy() does.
  const withThesis = addThesis(s, { symbol: "NVDA", title: "AI", rationale: "Data centers", risks: "", conviction: 3 });
  const p2 = must(previewDiscipline(withThesis, sum, [{ side: "buy", symbol: "NVDA", shares: 10, price: 150, planned: true }], NOW) ?? undefined);
  assert.ok(p2.after > p.after);
  // Oversized buy: the hint says how many shares stay within the guide.
  const big = must(previewDiscipline(withThesis, sum, [{ side: "buy", symbol: "KO", shares: 40, price: 100, planned: true }], NOW) ?? undefined);
  assert.ok(big.after < big.before);
  assert.match(big.reason ?? "", /KO would be \d+% of your portfolio \(guide: 20%\)/);
  assert.match(big.keepHint ?? "", /Buy \d+ shares? or fewer to stay within the 20% sizing guide\./);
});

test("preview: sells, stop sells, limit orders, $-amount style fractional input and baskets", () => {
  const s = account(1_000, [
    { symbol: "AAPL", shares: 10, cost: 100, thesis: true },
    { symbol: "TSLA", shares: 10, cost: 100 },
  ]);
  const sum = summarizePortfolio(s, s.holdings.map((h) => q(h.symbol, h.avgCost)));
  // Selling the undocumented holding raises thesis coverage.
  const sell = must(previewDiscipline(s, sum, [{ side: "sell", symbol: "TSLA", shares: 10, price: 100 }], NOW) ?? undefined);
  assert.ok(sell.after > sell.before);
  // A stop sell protects the position (Alerts & stops) without changing holdings.
  const stop = must(previewDiscipline(s, sum, [{ side: "sell", symbol: "TSLA", shares: 10, price: 80, kind: "stop" }], NOW) ?? undefined);
  assert.ok(stop.after > stop.before);
  // A limit buy changes nothing until it fills.
  const limit = must(previewDiscipline(s, sum, [{ side: "buy", symbol: "NVDA", shares: 5, price: 100, kind: "limit" }], NOW) ?? undefined);
  assert.equal(limit.delta, 0);
  // Fractional shares from a $ amount.
  const frac = must(previewDiscipline(s, sum, [{ side: "buy", symbol: "AAPL", shares: 2.5, price: 100, planned: true }], NOW) ?? undefined);
  assert.ok(Number.isFinite(frac.after));
  // Basket: sells first, then buys; same result as applying them one by one.
  const basket = must(
    previewDiscipline(
      s,
      sum,
      [
        { side: "buy", symbol: "KO", shares: 5, price: 60, planned: true },
        { side: "sell", symbol: "TSLA", shares: 10, price: 100 },
      ],
      NOW,
    ) ?? undefined,
  );
  assert.equal(basket.before, sell.before);
  assert.ok(basket.result.rows.every((r) => r.symbol !== "TSLA"));
  assert.ok(basket.result.rows.some((r) => r.symbol === "KO"));
  // Nothing valid typed → no preview; a missing price → no preview.
  assert.equal(previewDiscipline(s, sum, [], NOW), null);
  assert.equal(previewDiscipline(s, sum, [{ side: "buy", symbol: "KO", shares: 0, price: 50 }], NOW), null);
  assert.equal(previewDiscipline(s, sum, [{ side: "buy", symbol: "KO", shares: 1, price: Number.NaN }], NOW), null);
  // Selling a ticker you don't hold changes nothing.
  assert.equal(must(previewDiscipline(s, sum, [{ side: "sell", symbol: "MSFT", shares: 1, price: 10 }], NOW) ?? undefined).delta, 0);
});

test("preview after a real fill matches the live score (same function)", () => {
  let s = account(10_000, [{ symbol: "KO", shares: 20, cost: 100, thesis: true }]);
  const sum = summarizePortfolio(s, [q("KO", 100), q("XOM", 100)]);
  const p = must(previewDiscipline(s, sum, [{ side: "buy", symbol: "XOM", shares: 10, price: 100, planned: true }], NOW) ?? undefined);
  s = buy(s, { symbol: "XOM", shares: 10, price: 100 }, "", { plan: { why: "w", exit: "e", risk: 10 } });
  const after = disciplineScore(s, summarizePortfolio(s, [q("KO", 100), q("XOM", 100)]), NOW);
  assert.equal(p.after, after.score);
});

test("daily snapshots: one per market day, capped, weights only on the newest two, re-save throttled", () => {
  const s = account(0, [{ symbol: "AAPL", shares: 10, cost: 100, thesis: true }, { symbol: "TSLA", shares: 10, cost: 100 }]);
  const r = score(s);
  const day = scoreDayFrom(r, "2026-12-29");
  assert.deepEqual(day.p.length, 5);
  assert.equal(day.s, r.score);
  let list: ScoreDay[] = [];
  for (let i = 0; i < 120; i += 1) {
    const d = new Date(Date.parse("2026-06-01T12:00:00Z") + i * 86_400_000).toISOString().slice(0, 10);
    list = withScoreDay(list, { ...day, d });
  }
  assert.equal(list.length, SCORE_DAYS_MAX);
  assert.equal(list.filter((x) => x.w).length, 2);
  assert.equal(withScoreDay(list, { ...day, d: must(list.at(-1)).d }).length, SCORE_DAYS_MAX, "same date replaces");
  // Market days only; first of the day at once, a changed score at most every 30 minutes.
  assert.equal(shouldSaveScoreDay([], { ...day, d: "2026-12-26" }, 0, NOW), false, "Saturday");
  assert.equal(shouldSaveScoreDay([], day, NOW, NOW), true);
  assert.equal(shouldSaveScoreDay([day], day, 0, NOW), false, "unchanged");
  const changed = { ...day, s: day.s - 3 };
  assert.equal(shouldSaveScoreDay([day], changed, NOW - 60_000, NOW), false);
  assert.equal(shouldSaveScoreDay([day], changed, NOW - 31 * 60_000, NOW), true);
  // The saved shape passes the account schema (optional field, no version bump).
  assert.equal(must(createInitialState().achievements).scoreDays, undefined);
});

test("today line: 60 → 57 with the top reason (a spike over the sizing guide)", () => {
  const s = account(2_000, [
    { symbol: "NVDA", shares: 10, cost: 200, thesis: true },
    { symbol: "KO", shares: 40, cost: 50, thesis: true },
    { symbol: "XOM", shares: 20, cost: 100, thesis: true },
    { symbol: "VTI", shares: 10, cost: 200, thesis: true },
  ]);
  const yesterday = scoreDayFrom(score(s), "2026-12-28");
  const now = score(s, { NVDA: 320 });
  const line = must(todayLine([yesterday], "2026-12-29", now) ?? undefined);
  assert.equal(line.label, "Today");
  assert.equal(line.from, yesterday.s);
  assert.equal(line.to, now.score);
  assert.match(line.reason ?? "", /^NVDA rose to 29% of your portfolio, above the 20% sizing guide\.$/);
  // Weekend: "Since Mon" and only when the score moved.
  assert.equal(todayLine([yesterday], "2027-01-02", score(s)), null);
  assert.match(must(todayLine([yesterday], "2027-01-02", now) ?? undefined).label, /^Since Mon$/);
  assert.equal(todayLine([], "2026-12-29", now), null, "no baseline yet");
  assert.equal(dayReason(yesterday, score(s)), null);
  // Sparkline: saved days + today's live score, at most 30.
  assert.deepEqual(sparkPoints([yesterday], "2026-12-29", 57), [{ d: "2026-12-28", s: yesterday.s }, { d: "2026-12-29", s: 57 }]);
});

test("one score everywhere: leagues, report card and recap read the same useDiscipline()", () => {
  const read = (p: string) => readFileSync(path.join(process.cwd(), p), "utf8");
  assert.match(read("src/components/leagues-view.tsx"), /disciplineScore: discipline\.score/);
  assert.match(read("src/components/leagues-view.tsx"), /useDiscipline\(\)/);
  assert.match(read("src/components/report-card-view.tsx"), /useDiscipline\(\)/);
  assert.match(read("src/components/discipline-card.tsx"), /recordDisciplineForSession\(score\)/);
});

test("FAQ explains the Discipline Score, dollar weighting and that it moves with the market", () => {
  const e = must(allFaqEntries().find((x) => x.id === "discipline-score"));
  assert.match(e.a, /invested \$/);
  assert.match(e.a, /moves with the market/);
  assert.match(e.a, /By stock/);
  assert.match(e.a, /never/);
});
