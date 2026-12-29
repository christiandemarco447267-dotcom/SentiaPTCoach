// Dec 29, 2026: the demo starter mix is VTI 20% / VXUS 8% / BND 7% (VTI was 25%), the rest cash,
// so no starter position starts over the Discipline Score sizing guide (DISCIPLINE_RULES.maxPositionPct).
import { test } from "node:test";
import assert from "node:assert/strict";
import { ACCOUNT_SIZE_PRESETS, STARTER_MAX_POSITION_SHARE, STARTER_WEIGHTS, starterPositions, starterPricesFromQuotes } from "./account-size";
import { DISCIPLINE_RULES, disciplineScore } from "./discipline";
import { summarizePortfolio } from "./portfolio";
import { DEMO_UNIVERSE } from "./market";
import { createInitialState } from "./storage";
import { resetWorkspace, chooseStartingSize } from "./past-runs";
import { must } from "./test-must";
import type { AppState, Quote } from "./types";

const guide = DISCIPLINE_RULES.maxPositionPct / 100;
const quotesAt = (s: AppState, prices: Record<string, number> = {}): Quote[] =>
  s.holdings.map((h) => {
    const price = prices[h.symbol] ?? h.avgCost;
    return { symbol: h.symbol, price, previousClose: price, changePercent: 0, source: "demo" };
  });
const sizingOf = (s: AppState, prices: Record<string, number> = {}) =>
  must(disciplineScore(s, summarizePortfolio(s, quotesAt(s, prices))).parts.find((p) => p.key === "sizing"));

test("starter weights: VTI 20%, VXUS 8%, BND 7% (35% invested, the rest cash); none over the sizing guide", () => {
  assert.deepEqual(
    STARTER_WEIGHTS.map((w) => [w.symbol, w.weight]),
    [
      ["VTI", 0.2],
      ["VXUS", 0.08],
      ["BND", 0.07],
    ],
  );
  assert.equal(STARTER_MAX_POSITION_SHARE, guide, "the starter cap is the Discipline Score sizing constant");
  for (const w of STARTER_WEIGHTS) assert.ok(w.weight <= guide, `${w.symbol} weight ${w.weight} <= guide ${guide}`);
  assert.ok(STARTER_WEIGHTS.reduce((sum, w) => sum + w.weight, 0) < 1, "weights leave room for cash");
});

test("every starter position is at or under the sizing guide at the price it is bought at, for every size", () => {
  const priceSets: Record<string, number>[] = [
    {},
    { VTI: 362.76, VXUS: 77.97, BND: 70.66 },
    { VTI: 245.5, VXUS: 58.2, BND: 72.1 },
    { VTI: 100.01, VXUS: 33.33, BND: 9.99 },
    { VTI: 999.99, VXUS: 0.5, BND: 1 },
  ];
  for (const prices of priceSets) {
    for (const size of [...ACCOUNT_SIZE_PRESETS, 1_234, 2_000, 4_999, 7_777, 33_333, 777_777]) {
      const s = createInitialState(size, { prices });
      const total = s.cash + s.holdings.reduce((sum, h) => sum + h.shares * h.avgCost, 0);
      assert.ok(Math.abs(total - size) < 0.005, `${size}: cash + positions = size`);
      for (const h of s.holdings) {
        const share = (h.shares * h.avgCost) / total;
        assert.ok(share <= guide + 1e-12, `${size} @ ${JSON.stringify(prices)}: ${h.symbol} is ${(share * 100).toFixed(3)}% (> ${DISCIPLINE_RULES.maxPositionPct}%)`);
        if (prices[h.symbol] !== undefined) assert.equal(h.avgCost, prices[h.symbol], "bought at the given price");
      }
      if (s.holdings.length) assert.equal(sizingOf(s, prices).points, 20, `${size}: full sizing credit at the buy prices`);
    }
  }
});

test("default $50K demo: VTI just under 20%, full Position sizing credit", () => {
  const s = createInitialState();
  const vti = must(s.holdings.find((h) => h.symbol === "VTI"));
  const share = (vti.shares * vti.avgCost) / 50_000;
  assert.ok(share <= 0.2 && share > 0.18, `VTI ${share}`);
  assert.equal(sizingOf(s).points, 20);
  assert.ok(s.cash >= 50_000 * 0.64, "about 65% starts as cash");
});

test("starter prices come from real quotes when given; bad ones fall back to the fixed prices", () => {
  assert.deepEqual(
    starterPricesFromQuotes([
      { symbol: "VTI", price: 300 },
      { symbol: "AAPL", price: 200 },
      { symbol: "BND", price: Number.NaN },
      { symbol: "VXUS", price: -1 },
    ]),
    { VTI: 300 },
  );
  const fixed = new Map(STARTER_WEIGHTS.map((w) => [w.symbol, w.avgCost]));
  const out = starterPositions(50_000, { VTI: 300, VXUS: Number.NaN, BND: 0 });
  assert.equal(must(out.find((p) => p.symbol === "VTI")).avgCost, 300);
  assert.equal(must(out.find((p) => p.symbol === "VTI")).shares, 33); // floor(10,000 / 300)
  assert.equal(must(out.find((p) => p.symbol === "VXUS")).avgCost, fixed.get("VXUS"));
  assert.equal(must(out.find((p) => p.symbol === "BND")).avgCost, fixed.get("BND"));
});

test("Reset workspace and the sign-up size pick buy the starter at the device's prices", () => {
  const prices = { VTI: 400, VXUS: 80, BND: 70 };
  const reset = resetWorkspace(createInitialState(25_000), prices);
  assert.equal(must(reset.holdings.find((h) => h.symbol === "VTI")).avgCost, 400);
  assert.equal(must(reset.holdings.find((h) => h.symbol === "VTI")).shares, 12); // floor(5,000 / 400)
  const picked = chooseStartingSize(createInitialState(), 10_000, prices);
  assert.equal(must(picked.holdings.find((h) => h.symbol === "VTI")).shares, 5); // floor(2,000 / 400)
  assert.equal(sizingOf(picked).points, 20);
});

test("demo-feed prices for the starter funds stay near their fallback buy prices (no big fake gain or loss)", () => {
  for (const w of STARTER_WEIGHTS) {
    const base = must(DEMO_UNIVERSE.find((u) => u.symbol === w.symbol)).base;
    assert.ok(Math.abs(base / w.avgCost - 1) < 0.02, `${w.symbol}: demo base ${base} vs buy price ${w.avgCost}`);
  }
});
