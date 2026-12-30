// Dec 29, 2026 bug-scan follow-up: Compare hides numbers that don't compare (banks / insurers, implausible
// values), and the Help chat answers Reset workspace, basket, Markets and Compare questions itself.
import assert from "node:assert/strict";
import { test } from "node:test";
import { type FundRow } from "./fundamentals";
import { DATA_LOOKS_OFF, leaderOf, makeQuiz, metricText, metricValue, notComparable } from "./compare";
import { bestFaq } from "./support-faq";

const frow = (symbol: string, p: Partial<FundRow>): FundRow => ({
  symbol, name: symbol, industry: null, country: "US", marketCap: null, logo: null,
  revenueGrowth: null, netMargin: null, pe: null, debtToEquity: null, return52w: null, return13w: null, returnYtd: null,
  dividendYield: null, fiscalPeriod: null, rec: null, asOf: "2026-12-29", fetchedAt: "2026-12-29T21:00:00Z", source: "Finnhub", ...p,
});

const JPM = frow("JPM", { industry: "Banking", revenueGrowth: 108.98, netMargin: 33.1, debtToEquity: 2.4, pe: 15.2, return52w: 30.1 });
const BAC = frow("BAC", { industry: "Banking", revenueGrowth: 4.2, netMargin: 25, debtToEquity: 1.1, pe: 13.9, return52w: 22.4 });
const MSFT = frow("MSFT", { industry: "Technology", revenueGrowth: 15.6, netMargin: 36, debtToEquity: 0.2, pe: 35.1, return52w: 12 });

test("banks and insurers: revenue growth, margin and debt/equity show — and never lead; P/E and return still compare", () => {
  assert.equal(notComparable(JPM, "revenueGrowth"), "Not comparable for banks");
  assert.equal(notComparable(frow("AIG", { industry: "Insurance" }), "netMargin"), "Not comparable for insurers");
  assert.equal(notComparable(frow("V", { industry: "Financial Services" }), "debtToEquity"), "Not comparable for banks");
  assert.equal(notComparable(JPM, "pe"), null);
  assert.equal(metricText(JPM, "revenueGrowth"), "—");
  assert.equal(metricValue(JPM, "netMargin"), null);
  assert.equal(metricText(JPM, "pe"), "15.2");
  // JPM's 108.98% no longer "wins" revenue growth; with only MSFT left there's no leader.
  assert.equal(leaderOf([JPM, BAC, MSFT], "revenueGrowth"), null);
  assert.equal(leaderOf([JPM, BAC, MSFT], "pe"), "BAC");
  for (let seed = 0; seed < 12; seed += 1) {
    const q = makeQuiz([JPM, BAC, MSFT], seed);
    assert.ok(q && !["revenueGrowth", "netMargin", "debtToEquity"].includes(q.metric), `quiz never asks a hidden metric (seed ${seed})`);
  }
});

test("implausible values show — (Data looks off) for any company", () => {
  const odd = frow("ODD", { industry: "Technology", revenueGrowth: -140, netMargin: 250 });
  assert.equal(notComparable(odd, "revenueGrowth"), DATA_LOOKS_OFF);
  assert.equal(notComparable(odd, "netMargin"), DATA_LOOKS_OFF);
  assert.equal(notComparable(frow("NEG", { netMargin: -100 }), "netMargin"), null, "−100% is the edge, still shown");
  assert.equal(notComparable(frow("G", { revenueGrowth: 100 }), "revenueGrowth"), null);
  assert.equal(notComparable(MSFT, "revenueGrowth"), null);
  assert.equal(metricText(odd, "netMargin"), "—");
});

test("Help chat answers these on the device instead of falling back to email", () => {
  const cases: [string, string][] = [
    ["How do I reset my workspace?", "reset-workspace"],
    ["What does reset do?", "reset-workspace"],
    ["start over with a fresh portfolio", "reset-workspace"],
    ["How does the basket work?", "basket"],
    ["Can I place several trades at once?", "basket"],
    ["save a basket", "basket"],
    ["How do I set a score goal?", "score-goal"],
    ["What's on the Markets page?", "markets-page"],
    ["find stocks by sector", "market-explorer"],
    ["How do I compare two stocks?", "compare-coach"],
    ["I forgot my password, how do I reset it?", "forgot-password"],
  ];
  for (const [q, id] of cases) assert.equal(bestFaq(q)?.faq.id ?? null, id, q);
});
