import { beforeEach, describe, expect, it } from "vitest";
import { handle } from "../src/index";
import {
  cleanPeers,
  clearFundamentalsCache,
  getRows,
  getSectors,
  getUniverse,
  newBudget,
  oneMonthReturn,
  parseCompareSymbols,
  parseFundamentals,
  parseRecommendation,
  SECTOR_FUNDS,
  UNIVERSE_ETFS,
  UNIVERSE_STOCKS,
  universeToFill,
  FILL_RESERVE,
  type FundRow,
} from "../src/fundamentals";
import { finnhubAllowed } from "../src/quote";
import { ctx, FakeKV, makeEnv, PAGES } from "./helpers";
import { finnhubMock, KEY, metricBody, MSFT_METRIC, MSFT_PROFILE, NOW, resetAll, yahooBars } from "./fundamentals-fixtures";

beforeEach(resetAll);

describe("parsing Finnhub (missing data stays missing)", () => {
  it("maps the fields, converts market cap to dollars, keeps the fiscal period and asOf", () => {
    const r = parseFundamentals("MSFT", MSFT_PROFILE, MSFT_METRIC, NOW);
    expect(r).toMatchObject({
      name: "Microsoft Corporation",
      industry: "Technology",
      marketCap: 3_443_749_180_991,
      revenueGrowth: 17.91,
      netMargin: 41.17,
      pe: 24.14,
      debtToEquity: 0.23,
      return52w: -4.92,
      dividendYield: 0.79,
      fiscalPeriod: "2026-09-30",
      asOf: "2026-12-29",
      source: "Finnhub",
    });
  });
  it("never invents: empty answers give nulls; a negative P/E is not shown as a P/E", () => {
    const r = parseFundamentals("ZZZZ", {}, { metric: { peTTM: -12.3 } }, NOW);
    for (const k of ["name", "industry", "marketCap", "revenueGrowth", "netMargin", "pe", "debtToEquity", "return52w", "dividendYield", "fiscalPeriod", "logo"] as const) expect(r[k]).toBeNull();
    expect(parseFundamentals("X", { logo: "http://insecure/x.png" }, null, NOW).logo).toBeNull();
    expect(parseFundamentals("X", null, { metric: { peTTM: "12" } }, NOW).pe).toBeNull();
    // A company that pays nothing: Finnhub's indicated annual dividend is exactly 0 (real data, not a guess).
    expect(parseFundamentals("PANW", {}, { metric: { currentDividendYieldTTM: null, dividendIndicatedAnnual: 0 } }, NOW).dividendYield).toBe(0);
  });
  it("recommendation: newest month, totals; peers: valid, unique, not self", () => {
    expect(parseRecommendation([{ period: "2026-11-01", buy: 1 }, { period: "2026-12-01", strongBuy: 22, buy: 40, hold: 2 }])).toEqual({ period: "2026-12-01", strongBuy: 22, buy: 40, hold: 2, sell: 0, strongSell: 0, total: 64 });
    expect(parseRecommendation([])).toBeNull();
    expect(parseRecommendation({ error: "x" })).toBeNull();
    expect(cleanPeers("MSFT", ["MSFT", "ORCL", "bad ticker", "NOW", "ORCL", "CRWD"], 3)).toEqual(["ORCL", "NOW", "CRWD"]);
  });
  it("1-month return from daily closes with the dates used", () => {
    const r = oneMonthReturn(yahooBars());
    expect(r?.to).toBe("2026-12-29");
    expect(r?.from).toBe("2026-11-29");
    expect(r?.value).toBeCloseTo(((145 - 115) / 115) * 100, 1);
    expect(oneMonthReturn({ chart: { result: [] } })).toBeNull();
  });
  it("compare symbols are validated and capped at 4", () => {
    expect(parseCompareSymbols("msft, googl")).toEqual({ symbols: ["MSFT", "GOOGL"] });
    expect("error" in parseCompareSymbols("A,B,C,D,E")).toBe(true);
    expect("error" in parseCompareSymbols("../etc")).toBe(true);
  });
});

describe("cache and rate limits", () => {
  it("fetches once, then serves from memory / KV for 24 h", async () => {
    const kv = new FakeKV();
    const env = makeEnv(KEY, kv);
    const m = finnhubMock();
    const a = await getRows(["MSFT"], true, env, m.f, NOW);
    expect(a.rows[0]?.rec?.total).toBe(64);
    const calls = m.calls.length;
    expect(calls).toBe(3);
    await getRows(["MSFT"], true, env, m.f, NOW + 3_600_000);
    expect(m.calls.length).toBe(calls);
    clearFundamentalsCache(); // a new instance still has KV
    await getRows(["MSFT"], true, env, m.f, NOW + 2 * 3_600_000);
    expect(m.calls.length).toBe(calls);
    await getRows(["MSFT"], true, env, m.f, NOW + 25 * 3_600_000); // stale → refetch
    expect(m.calls.length).toBe(calls * 2);
  });

  it("on a 429 it backs off, serves the older row with its own date, and says busy when there is none", async () => {
    const kv = new FakeKV();
    const env = makeEnv(KEY, kv);
    await getRows(["MSFT"], false, env, finnhubMock().f, NOW);
    clearFundamentalsCache();
    const limited = finnhubMock({ status: 429 });
    const later = NOW + 30 * 3_600_000;
    const r = await getRows(["MSFT", "GOOGL"], false, env, limited.f, later);
    expect(r.rows.map((x) => x.symbol)).toEqual(["MSFT"]);
    expect(r.rows[0]?.asOf).toBe("2026-12-29");
    expect(r.stale).toEqual(["MSFT"]);
    expect(r.errors[0]).toMatchObject({ symbol: "GOOGL", error: expect.stringMatching(/busy/) });
    expect(r.partial).toBe(true);
    const before = limited.calls.length;
    expect(before).toBe(1); // stopped after the first 429
    await getRows(["GOOGL"], false, env, limited.f, later + 10_000); // still backing off
    expect(limited.calls.length).toBe(before);
  });

  it("stays within the per-request call budget", async () => {
    const env = makeEnv(KEY);
    const m = finnhubMock();
    const budget = newBudget(4);
    const r = await getRows(["AAPL", "MSFT", "GOOGL"], false, env, m.f, NOW, budget);
    expect(m.calls.length).toBeLessThanOrEqual(4);
    expect(r.rows.length).toBe(2);
    expect(r.partial).toBe(true);
  });

  it("company data leaves room in Finnhub's minute for live quotes; the list fill leaves half", async () => {
    const env = makeEnv(KEY);
    const m = finnhubMock();
    // The list fill stops at 25 of the 50 per-minute calls…
    for (let i = 0; i < 4; i += 1) await getUniverse(env, m.f, NOW + i);
    expect(m.calls.length).toBe(25);
    // …company data can use up to 40…
    await getRows(["AAPL", "MSFT", "GOOGL", "AMZN", "NVDA", "META", "TSLA", "ORCL"], false, env, m.f, NOW + 10, newBudget(30));
    expect(m.calls.length).toBe(40);
    // …and live quotes still have the last 10.
    expect(finnhubAllowed(NOW + 20)).toBe(true);
  });

  it("universe fills a few symbols per request and keeps one KV blob", async () => {
    const kv = new FakeKV();
    const env = makeEnv(KEY, kv);
    const m = finnhubMock();
    const first = await getUniverse(env, m.f, NOW);
    expect(first.rows.length).toBe(10);
    expect(first.pending).toBe(UNIVERSE_STOCKS.length + UNIVERSE_ETFS.length - 10);
    expect(m.calls.length).toBeLessThanOrEqual(24);
    expect([...kv.store.keys()].filter((k) => k.startsWith("fund:v1:"))).toEqual([]); // no per-symbol writes
    const second = await getUniverse(env, m.f, NOW + 61_000); // next minute (the fill uses at most half a minute's calls)
    expect(second.rows.length).toBe(20);
    expect(universeToFill({ rows: {} }, NOW, 3)).toEqual(UNIVERSE_STOCKS.slice(0, 3));
    expect(FILL_RESERVE).toBe(25);
  });

  it("sector funds: 11 + SPY, 1M from closes, 3M/YTD/1Y from Finnhub, cached 15 min", async () => {
    const env = makeEnv(KEY);
    const m = finnhubMock();
    const s = await getSectors(env, m.f, NOW);
    expect(s.funds.map((x) => x.etf)).toEqual(SECTOR_FUNDS.map((x) => x.etf));
    expect(s.benchmark?.etf).toBe("SPY");
    expect(s.funds[0]).toMatchObject({ r1mTo: "2026-12-29", r3m: null, r1y: 20.2, asOf: "2026-12-29" });
    expect(s.sources).toEqual({ r1m: "Yahoo Finance daily closes", r3m: "Finnhub" });
    const n = m.calls.length;
    await getSectors(env, m.f, NOW + 10 * 60_000);
    expect(m.calls.length).toBe(n);
  });
});

describe("routes", () => {
  const get = (path: string, ip = "198.51.100.7") => new Request(`https://api.test${path}`, { headers: { Origin: PAGES, "CF-Connecting-IP": ip } });

  it("503 without a key; 400 on bad input; data with source", async () => {
    expect((await handle(get("/sectors"), makeEnv(), ctx, finnhubMock().f, NOW)).status).toBe(503);
    const env = makeEnv(KEY);
    expect((await handle(get("/fundamentals?symbols=A,B,C,D,E"), env, ctx, finnhubMock().f, NOW)).status).toBe(400);
    const res = await handle(get("/fundamentals?symbols=MSFT&rec=1"), env, ctx, finnhubMock().f, NOW);
    const body = (await res.json()) as { rows: FundRow[]; source: string };
    expect(body.source).toBe("Finnhub");
    expect(body.rows[0]?.rec?.period).toBe("2026-12-01");
    const peers = (await (await handle(get("/peers?symbol=MSFT"), env, ctx, finnhubMock().f, NOW)).json()) as { peers: string[]; more: string[] };
    expect(peers.peers).toEqual(["ORCL", "NOW", "CRWD"]);
    expect(peers.more).toEqual(["ZS"]);
  });

  it("rate limits each visitor", async () => {
    const env = makeEnv(KEY);
    const m = finnhubMock();
    let last = 200;
    for (let i = 0; i < 31; i += 1) last = (await handle(get("/sectors", "203.0.113.50"), env, ctx, m.f, NOW)).status;
    expect(last).toBe(429);
  });
});
