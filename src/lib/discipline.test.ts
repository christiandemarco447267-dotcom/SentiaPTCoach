import assert from "node:assert/strict";
import { test } from "node:test";
import { addAlert } from "./alerts";
import { DISCIPLINE_RULES, disciplineScore, gradeFor, milestoneFor, weakestPart } from "./discipline";
import { summarizePortfolio } from "./portfolio";
import { buy, createInitialState } from "./storage";
import { setStressTest } from "./stress-test";
import type { AppState, Quote } from "./types";
import { must } from "./test-must";

const quotes = (s: AppState): Quote[] => s.holdings.map((h) => ({ symbol: h.symbol, price: h.avgCost, previousClose: h.avgCost, changePercent: 0, source: "demo" }));
const score = (s: AppState) => disciplineScore(s, summarizePortfolio(s, quotes(s)));

test("seeded demo account scores well but leaves room for alerts/stops", () => {
  const result = score(createInitialState());
  assert.equal(result.parts.length, 5);
  assert.equal(result.parts.reduce((s, p) => s + p.max, 0), 100);
  const by = Object.fromEntries(result.parts.map((p) => [p.key, p]));
  assert.equal(must(by.thesis).points, 20);
  assert.equal(must(by.biases).points, 20);
  assert.equal(must(by.riskTools).points, 0);
  assert.ok(result.score >= 60 && result.score <= 85, `score ${result.score}`);
  assert.equal(weakestPart(result)?.key, "riskTools");
});

test("alerts and stress-test exits raise the risk-tools part", () => {
  let s = createInitialState();
  const before = score(s).score;
  s = addAlert(s, { symbol: "VTI", direction: "below", price: 200 });
  const vxusThesis = s.theses.find((t) => t.symbol === "VXUS")!;
  s = setStressTest(s, vxusThesis.id, { disproof: "International keeps lagging for 5 years", exitPrice: 45 });
  const after = score(s);
  assert.ok(after.score > before);
  assert.equal(after.parts.find((p) => p.key === "riskTools")?.detail.includes("(2 of 3 holdings)"), true);
});

test("an oversized, undocumented position is penalised", () => {
  let s = createInitialState();
  s = buy(s, { symbol: "TSLA", shares: 100, price: 240 }); // ~$24k, no thesis
  const result = score(s);
  const by = Object.fromEntries(result.parts.map((p) => [p.key, p]));
  assert.ok(must(by.sizing).points < 20);
  assert.ok(must(by.thesis).points < 20);
  assert.ok(result.score < score(createInitialState()).score);
});

test("an all-cash account gets no diversification credit; score stays in 0–100", () => {
  const s: AppState = { ...createInitialState(), holdings: [] };
  const result = score(s);
  assert.equal(result.parts.find((p) => p.key === "diversification")?.points, 0);
  assert.ok(result.score >= 0 && result.score <= 100);
});

test("grades and milestones", () => {
  assert.equal(gradeFor(92), "Excellent");
  assert.equal(gradeFor(71), "Strong");
  assert.equal(gradeFor(55), "Building");
  assert.equal(gradeFor(10), "Needs work");
  assert.equal(milestoneFor(59), 0);
  assert.equal(milestoneFor(60), 60);
  assert.equal(milestoneFor(89), 75);
  assert.equal(milestoneFor(100), 90);
});

test("a planned first guided buy keeps Biases avoided at full credit (starter trades never count)", () => {
  let s = createInitialState();
  // Guided first buy of a starter ticker, priced well above the seeded cost and on a big up day.
  s = buy(s, { symbol: "VXUS", shares: 3, price: 70 }, "Quick Start", {
    dayChange: 4.5,
    plan: { why: "Diversify beyond the US", exit: "Sell if my thesis breaks", risk: 25 },
  });
  const result = score(s);
  const biases = result.parts.find((p) => p.key === "biases")!;
  assert.equal(result.bias.total, 0);
  assert.equal(biases.points, 20);
  assert.ok(result.score >= 60, `score ${result.score}`);
});

test("sizing detail says how many positions are over the cap in plain words", () => {
  let s = createInitialState();
  s = buy(s, { symbol: "TSLA", shares: 100, price: 240 });
  const detail = score(s).parts.find((p) => p.key === "sizing")?.detail ?? "";
  // Only TSLA: the demo's VTI sample starts at or under the 20% guide (VTI 20% since Dec 29, 2026).
  assert.match(detail, /1 position is over 20% of your portfolio\.$/);
  assert.doesNotMatch(detail, /above 20%\)/);
});

test("sizing guide is 20% of the total portfolio (cash included); full 20-point penalty at 40%", () => {
  assert.equal(DISCIPLINE_RULES.maxPositionPct, 20);
  assert.equal(DISCIPLINE_RULES.zeroCreditPositionPct, 40);
  const sizing = (weights: number[]) => {
    let s = createInitialState();
    s = { ...s, holdings: [], cash: 0 };
    const total = 10_000;
    const holdings = weights.map((w, i) => ({ id: `h${i}`, symbol: ["KO", "XOM", "JNJ", "PG", "WMT", "PEP"][i] ?? `S${i}`, name: "x", shares: 1, avgCost: (w / 100) * total, price: (w / 100) * total, hasQuote: true, marketValue: (w / 100) * total, costBasis: (w / 100) * total, gain: 0, gainPercent: 0, dayChange: 0, dayChangePercent: 0 }));
    const cash = total - holdings.reduce((a, h) => a + h.marketValue, 0);
    return disciplineScore(s, { cash, total, holdings } as unknown as Parameters<typeof disciplineScore>[1]).parts.find((p) => p.key === "sizing")!;
  };
  assert.equal(sizing([20, 20, 20, 20, 20]).points, 20); // exactly at the guide: full credit
  assert.equal(sizing([30, 10]).points, 10); // halfway from 20% to 40%: half the points
  assert.equal(sizing([40]).points, 0); // 40%: all 20 points
  const one = sizing([25, 10]);
  assert.equal(one.points, 15);
  assert.match(one.detail, /1 position is over 20% of your portfolio\.$/);
});
