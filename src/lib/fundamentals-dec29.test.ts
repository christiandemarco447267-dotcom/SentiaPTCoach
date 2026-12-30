// Dec 29, 2026: curated stock list + company data helpers (missing data stays "—").
import assert from "node:assert/strict";
import { test } from "node:test";
import workerUniverse from "../../worker/src/universe.json";
import { UNIVERSE, UNIVERSE_SYMBOLS, universeEntry } from "./universe";
import { asOfLabel, capOrDash, explorerRows, filterExplorer, industriesOf, momentumLeaders, pctOrDash, ratioOrDash, sectorFromIndustry, sizeBucket, type UniverseRow } from "./fundamentals";
import { sectorOf, SECTORS } from "./sectors";

const urow = (symbol: string, patch: Partial<UniverseRow> = {}): UniverseRow => ({
  symbol,
  name: null,
  industry: null,
  marketCap: null,
  dividendYield: null,
  return13w: null,
  return52w: null,
  returnYtd: null,
  asOf: "2026-12-29",
  fetchedAt: "2026-12-29T21:00:00.000Z",
  ...patch,
});

test("the curated list matches the worker's copy, has no duplicates and every sector", () => {
  assert.deepEqual([...UNIVERSE_SYMBOLS].sort(), [...workerUniverse.stocks, ...workerUniverse.etfs].sort());
  assert.equal(new Set(UNIVERSE_SYMBOLS).size, UNIVERSE_SYMBOLS.length);
  for (const sector of SECTORS.filter((x) => !['US Broad Market', 'International', 'Bonds', 'Other'].includes(x))) assert.ok(UNIVERSE.filter((e) => e.kind === "stock" && e.sector === sector).length >= 7, sector);
  for (const etf of ["XLK", "XLF", "XLV", "XLY", "XLC", "XLI", "XLP", "XLE", "XLU", "XLRE", "XLB"]) assert.equal(universeEntry(etf)?.kind, "etf", etf);
  // The static sector map now knows the sector funds and new names; older entries keep their sector.
  assert.equal(sectorOf("XLY"), "Consumer Discretionary");
  assert.equal(sectorOf("XLRE"), "Real Estate");
  assert.equal(sectorOf("INTU"), "Technology");
  assert.equal(sectorOf("VTI"), "US Broad Market");
  assert.equal(sectorOf("ZZZZ"), "Other");
});

test("missing data shows a dash, never a made-up number", () => {
  assert.equal(pctOrDash(null), "—");
  assert.equal(pctOrDash(undefined), "—");
  assert.equal(pctOrDash(Number.NaN), "—");
  assert.equal(pctOrDash(17.91), "17.9%");
  assert.equal(pctOrDash(-4.9169, true), "\u22124.9%");
  assert.equal(pctOrDash(3, true), "+3.0%");
  assert.equal(ratioOrDash(null), "—");
  assert.equal(capOrDash(null), "—");
  assert.equal(capOrDash(0), "—");
  assert.equal(capOrDash(3_443_749_180_991), "$3.44T");
  assert.equal(capOrDash(812e9), "$812B");
  assert.equal(capOrDash(4.25e9), "$4.3B");
  assert.equal(asOfLabel("2026-12-29"), "Dec 29, 2026");
  assert.equal(asOfLabel(null), "—");
  assert.equal(asOfLabel("garbage"), "—");
});

test("size buckets by market value; unknown stays unknown", () => {
  assert.equal(sizeBucket(3e12), "mega");
  assert.equal(sizeBucket(200e9), "mega");
  assert.equal(sizeBucket(199e9), "large");
  assert.equal(sizeBucket(10e9), "large");
  assert.equal(sizeBucket(5e9), "mid");
  assert.equal(sizeBucket(1.5e9), "small");
  assert.equal(sizeBucket(null), null);
  assert.equal(sectorFromIndustry("Semiconductors"), "Technology");
  assert.equal(sectorFromIndustry("Banking"), "Financials");
  assert.equal(sectorFromIndustry("Media"), "Communication Services");
  assert.equal(sectorFromIndustry(null), null);
});

test("explorer rows: real data overrides labels; filters never guess unknown size or dividend in", () => {
  const rows = explorerRows([
    urow("MSFT", { name: "Microsoft Corporation", industry: "Technology", marketCap: 3.44e12, dividendYield: 0.79, return13w: -10.16 }),
    urow("KO", { industry: "Beverages", marketCap: 300e9, dividendYield: 2.9, return13w: 4.1 }),
    urow("PLTR", { industry: "Technology", marketCap: 400e9, dividendYield: 0, return13w: 12.5 }),
    urow("XLK", { return13w: -14.74 }),
  ]);
  const msft = rows.find((r) => r.symbol === "MSFT");
  assert.equal(msft?.size, "mega");
  assert.equal(msft?.paysDividend, true);
  const aapl = rows.find((r) => r.symbol === "AAPL"); // no real data yet
  assert.equal(aapl?.size, null);
  assert.equal(aapl?.paysDividend, null);
  assert.equal(aapl?.real, false);
  const xlk = rows.find((r) => r.symbol === "XLK");
  assert.equal(xlk?.size, null, "funds have no size bucket");
  assert.equal(xlk?.industry, "Fund (ETF)");

  const mega = filterExplorer(rows, { size: "mega" }).map((r) => r.symbol);
  assert.deepEqual(mega.sort(), ["KO", "MSFT", "PLTR"]);
  assert.deepEqual(filterExplorer(rows, { dividend: false }).map((r) => r.symbol), ["PLTR"]);
  assert.ok(!filterExplorer(rows, { dividend: true }).some((r) => r.symbol === "AAPL"));
  assert.deepEqual(filterExplorer(rows, { q: "chips", sector: "Technology", kind: "stock" }).map((r) => r.symbol).slice(0, 3), ["NVDA", "AVGO", "AMD"]);
  assert.ok(filterExplorer(rows, { q: "coffee" }).some((r) => r.symbol === "SBUX"));
  assert.ok(filterExplorer(rows, { q: "drinks" }).some((r) => r.symbol === "KO"));
  assert.deepEqual(filterExplorer(rows, { industry: "Beverages" }).map((r) => r.symbol), ["KO"]);
  assert.deepEqual(industriesOf(rows), ["Beverages", "Technology"]);
  assert.deepEqual(momentumLeaders(rows, 2).map((r) => r.symbol), ["PLTR", "KO"], "stocks only, by 13-week return");
});

