// Dec 29, 2026: Compare Coach (leaders, quiz, streak, no-advice language).
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ADVICE_PATTERNS, hasAdvice } from "../../worker/src/no-advice";
import { asOfLabel, type FundRow } from "./fundamentals";
import { COMPARE_DISCLAIMER, COMPARE_METRICS, askCompareCoach, leaderOf, makeQuiz, metricText, pickCompareSet, quizReveal, rowAsOf } from "./compare";
import { EMPTY_QUIZ, nextQuizStats, quizStatsOf } from "./quiz-stats";
import { createInitialState, parseStoredState, recordCompareQuiz } from "./storage";

// ---- Compare Coach --------------------------------------------------------------------------

const frow = (symbol: string, p: Partial<FundRow>): FundRow => ({
  symbol,
  name: symbol,
  industry: null,
  country: "US",
  marketCap: null,
  logo: null,
  revenueGrowth: null,
  netMargin: null,
  pe: null,
  debtToEquity: null,
  return52w: null,
  return13w: null,
  returnYtd: null,
  dividendYield: null,
  fiscalPeriod: null,
  rec: null,
  asOf: "2026-12-29",
  fetchedAt: "2026-12-29T21:00:00.000Z",
  source: "Finnhub",
  ...p,
});
// Real Finnhub numbers read Dec 29, 2026 (see sentia-qa-log.md).
const MSFT = frow("MSFT", { revenueGrowth: 17.91, netMargin: 41.17, pe: 24.14, debtToEquity: 0.23, return52w: -4.92, fiscalPeriod: "2026-09-30", rec: { period: "2026-12-01", strongBuy: 22, buy: 40, hold: 2, sell: 0, strongSell: 0, total: 64 } });
const GOOGL = frow("GOOGL", { revenueGrowth: 22.21, netMargin: 50.03, pe: 14.96, debtToEquity: 0.18, return52w: -7.45, fiscalPeriod: "2026-09-30", rec: { period: "2026-12-01", strongBuy: 20, buy: 39, hold: 9, sell: 0, strongSell: 0, total: 68 } });
const NODATA = frow("ZZZ", {});

test("leaders: highest, or lowest for P/E and debt; missing values and ties give no leader", () => {
  const rows = [MSFT, GOOGL, NODATA];
  assert.equal(leaderOf(rows, "revenueGrowth"), "GOOGL");
  assert.equal(leaderOf(rows, "netMargin"), "GOOGL");
  assert.equal(leaderOf(rows, "pe"), "GOOGL");
  assert.equal(leaderOf(rows, "debtToEquity"), "GOOGL");
  assert.equal(leaderOf(rows, "return52w"), "MSFT");
  assert.equal(leaderOf(rows, "analysts"), "MSFT");
  assert.equal(leaderOf([MSFT, NODATA], "pe"), null, "one value is not a comparison");
  assert.equal(leaderOf([MSFT, { ...GOOGL, netMargin: 41.17 }], "netMargin"), null, "tie");
  assert.equal(metricText(NODATA, "pe"), "—");
  assert.equal(metricText(NODATA, "analysts"), "—");
  assert.equal(metricText(MSFT, "analysts"), "62 of 64 positive");
  assert.equal(metricText(MSFT, "return52w"), "\u22124.9%");
  assert.equal(metricText(MSFT, "netMargin"), "41.2%");
  assert.equal(rowAsOf(MSFT, asOfLabel), "Finnhub · Dec 29, 2026 · results through Sep 30, 2026 · analysts Dec 1, 2026");
  assert.deepEqual(pickCompareSet("msft", ["ORCL", "NOW", "CRWD"]), ["MSFT", "ORCL", "NOW"]);
  assert.deepEqual(pickCompareSet("MSFT", ["MSFT", "ORCL"]), ["MSFT", "ORCL"]);
});

test("quiz: asks about a metric with a clear leader, reveals with the numbers, tracks a streak", () => {
  const rows = [MSFT, GOOGL];
  for (let seed = 0; seed < 12; seed += 1) {
    const q = makeQuiz(rows, seed);
    assert.ok(q);
    assert.equal(q.answer, leaderOf(rows, q.metric));
    assert.deepEqual(q.options, ["MSFT", "GOOGL"]);
    assert.ok(!hasAdvice(q.prompt), q.prompt);
  }
  const q = makeQuiz(rows, 1);
  assert.ok(q && q.metric === "netMargin");
  const right = quizReveal(rows, q, "GOOGL");
  assert.equal(right.correct, true);
  assert.match(right.text, /^Right\. MSFT 41\.2%, GOOGL 50\.0%\. Cents of profit/);
  const wrong = quizReveal(rows, q, "MSFT");
  assert.match(wrong.text, /^Not quite — it's GOOGL/);
  assert.equal(makeQuiz([MSFT, NODATA], 0), null);
  assert.notEqual(makeQuiz(rows, 0, "revenueGrowth")?.metric, "revenueGrowth");

  let s = quizStatsOf({});
  assert.deepEqual(s, EMPTY_QUIZ);
  s = nextQuizStats(nextQuizStats(nextQuizStats(s, true), true), false);
  assert.deepEqual(s, { streak: 0, best: 2, answered: 3, correct: 2 });
  assert.deepEqual(quizStatsOf({ compareQuiz: { streak: -1, best: 1.5, answered: 3, correct: 2 } }), { streak: 0, best: 0, answered: 3, correct: 2 });
});

test("the saved quiz streak round-trips the account save (optional field, no version bump)", () => {
  const s0 = createInitialState();
  const s1 = recordCompareQuiz(recordCompareQuiz(s0, true), true);
  assert.equal(s1.version, s0.version);
  const back = parseStoredState(JSON.stringify(s1));
  assert.deepEqual(back?.achievements.compareQuiz, { streak: 2, best: 2, answered: 2, correct: 2 });
  const bad = JSON.parse(JSON.stringify(s1)) as { achievements: { compareQuiz: { streak: number } } };
  bad.achievements.compareQuiz.streak = -1;
  assert.equal(parseStoredState(JSON.stringify(bad)), null, "a tampered value is rejected by the schema");
});

test("no-advice language: metric meanings, quiz prompts and the new screens never tell anyone what to trade", () => {
  for (const m of COMPARE_METRICS) {
    assert.ok(!hasAdvice(m.meaning), m.meaning);
    assert.ok(!hasAdvice(m.leaderWord), m.leaderWord);
  }
  assert.ok(ADVICE_PATTERNS.length > 5);
  const screens = ["src/components/compare-coach.tsx"];
  for (const file of screens) {
    const text = readFileSync(join(process.cwd(), file), "utf8");
    assert.ok(!/you should|better investment|undervalued|overvalued|buy now|sell now|strong buy/i.test(text), file);
  }
  const coach = readFileSync(join(process.cwd(), "src/components/compare-coach.tsx"), "utf8");
  assert.ok(coach.includes("COMPARE_DISCLAIMER"));
  assert.equal(COMPARE_DISCLAIMER, "Educational comparison, not investment advice.");
});

test("askCompareCoach makes no request while the Sentia API is not linked", async () => {
  const api = await import("./api-config");
  // Not linked to the API → a plain message, no request.
  const none = await askCompareCoach(["MSFT", "GOOGL"], null, (() => {
    throw new Error("no request expected");
  }) as unknown as typeof fetch);
  if (!api.apiConfigured()) assert.equal(none.ok, false);
});
