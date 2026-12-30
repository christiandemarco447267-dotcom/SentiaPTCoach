// Dec 29, 2026: Markets → Sectors (weights, sector returns, momentum, your mix) and the Find stocks screen text.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { SectorFund } from "./fundamentals";
import { marketSlices, mixGaps, sectorMomentum, sortByReturn, SP500_SECTORS, SP500_WEIGHTS_AS_OF, SP500_WEIGHTS_SOURCE, userSlices } from "./market-breakdown";
import { sectorOf } from "./sectors";

test("S&P 500 sector weights are dated, sourced and add to about 100%", () => {
  const total = SP500_SECTORS.reduce((a, s) => a + s.weight, 0);
  assert.ok(Math.abs(total - 100) < 0.5, `${total}`);
  assert.equal(SP500_SECTORS.length, 11);
  assert.equal(SP500_WEIGHTS_AS_OF, "2026-11-30");
  assert.match(SP500_WEIGHTS_SOURCE, /Schwab/);
  assert.equal(marketSlices().length, 11);
});

test("sector performance sorting, momentum, and your mix vs the market", () => {
  const f = (etf: string, r3m: number | null, r1m: number | null = 0): SectorFund => ({ etf, sector: etf, r1m, r1mFrom: null, r1mTo: null, r3m, rYtd: null, r1y: null, asOf: "2026-12-29" });
  const funds = [f("XLK", -14.7), f("XLP", 8.8), f("XLU", 10.4), f("XLB", null), f("XLRE", 8.7)];
  assert.deepEqual(sortByReturn(funds, "r3m").map((x) => x.etf), ["XLU", "XLP", "XLRE", "XLK", "XLB"]);
  assert.deepEqual(sectorMomentum(funds).map((x) => x.etf), ["XLU", "XLP", "XLRE"]);
  const mine = userSlices(
    [
      { symbol: "VTI", value: 10_000 },
      { symbol: "MSFT", value: 5_000 },
      { symbol: "NVDA", value: 5_000 },
      { symbol: "JPM", value: 0 },
    ],
    30_000,
    sectorOf,
  );
  assert.deepEqual(mine.map((s) => [s.label, s.value]), [
    ["Cash", 60],
    ["US Broad Market", 20],
    ["Information Technology", 20],
  ]);
  const gaps = mixGaps(mine, 2);
  assert.equal(gaps[0]?.label, "Information Technology");
  assert.equal(gaps[0]?.user, 50);
  assert.equal(gaps[0]?.diff, 15);
  assert.deepEqual(userSlices([], 0, sectorOf), []);
});

test("no-advice wording on the new Markets screens; momentum says it's past performance", () => {
  for (const file of ["src/components/market-breakdown.tsx", "src/components/stock-explorer.tsx", "src/components/browse-stocks-dialog.tsx"]) {
    const text = readFileSync(join(process.cwd(), file), "utf8");
    assert.ok(!/you should|better investment|undervalued|overvalued|buy now|sell now|strong buy/i.test(text), file);
  }
  const breakdown = readFileSync(join(process.cwd(), "src/components/market-breakdown.tsx"), "utf8");
  assert.ok(breakdown.includes("Past performance, not a prediction."));
});
