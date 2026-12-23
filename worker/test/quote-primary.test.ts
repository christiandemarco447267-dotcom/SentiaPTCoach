// F25 (Dec 23, 2026 assessment, part 2): a /quote answer says how the main price source did, so the
// app never shows backup or last-known prices as if everything were healthy.
import { beforeEach, describe, expect, it } from "vitest";
import { clearQuoteCache, getQuotes, primaryStatus } from "../src/quote";
import { jsonRes, makeEnv, mockFetch } from "./helpers";

const OPEN = Date.parse("Wed 2026-10-28 2:00 PM EDT (UTC-04:00)");
const finnhubOk = (c: number, pc: number, t: number) => jsonRes({ c, d: c - pc, dp: ((c - pc) / pc) * 100, pc, t: Math.floor(t / 1000) });
const yahooOk = (p: number, pc: number, t: number) => jsonRes({ chart: { result: [{ meta: { regularMarketPrice: p, previousClose: pc, regularMarketTime: Math.floor(t / 1000) } }] } });

beforeEach(() => clearQuoteCache());

describe("primaryStatus", () => {
  it("summarizes where the prices came from", () => {
    const fin = { symbol: "A", source: "finnhub" as const };
    const yah = { symbol: "B", source: "yahoo" as const };
    expect(primaryStatus([fin], new Set(), true)).toEqual({ primary: "ok", fallback: 0 });
    expect(primaryStatus([fin, yah], new Set(), true)).toEqual({ primary: "partial", fallback: 1 });
    expect(primaryStatus([yah], new Set(), true)).toEqual({ primary: "down", fallback: 1 });
    // A last-known Finnhub price (both sources failed just now) is not a healthy answer either.
    expect(primaryStatus([fin], new Set(["A"]), true)).toEqual({ primary: "down", fallback: 1 });
    expect(primaryStatus([yah], new Set(), false)).toEqual({ primary: "off", fallback: 1 });
  });
});

describe("getQuotes reports the main source's health", () => {
  it("ok when Finnhub priced everything", async () => {
    const { f } = mockFetch([
      ["market-status", () => jsonRes({ isOpen: true })],
      ["finnhub.io/api/v1/quote", () => finnhubOk(100, 99, OPEN - 5_000)],
    ]);
    const res = await getQuotes(["AAPL", "MSFT"], makeEnv({ FINNHUB_API_KEY: "k" }), f, OPEN);
    expect(res.primary).toBe("ok");
    expect(res.fallback).toBe(0);
  });

  it("down when Finnhub fails and every price is the backup's", async () => {
    const { f } = mockFetch([
      ["market-status", () => jsonRes({}, 500)],
      ["finnhub.io/api/v1/quote", () => jsonRes({}, 500)],
      ["yahoo.com/v8/finance/chart", () => yahooOk(50, 49, OPEN - 60_000)],
    ]);
    const res = await getQuotes(["AAPL", "MSFT"], makeEnv({ FINNHUB_API_KEY: "k" }), f, OPEN);
    expect(res.quotes.every((q) => q.source === "yahoo" && q.delayed)).toBe(true);
    expect(res.primary).toBe("down");
    expect(res.fallback).toBe(2);
  });

  it("partial when some prices came from the backup", async () => {
    const { f } = mockFetch([
      ["market-status", () => jsonRes({ isOpen: true })],
      ["finnhub.io/api/v1/quote?symbol=AAPL", () => finnhubOk(100, 99, OPEN - 5_000)],
      ["finnhub.io/api/v1/quote?symbol=MSFT", () => jsonRes({}, 500)],
      ["yahoo.com/v8/finance/chart/MSFT", () => yahooOk(400, 399, OPEN - 60_000)],
    ]);
    const res = await getQuotes(["AAPL", "MSFT"], makeEnv({ FINNHUB_API_KEY: "k" }), f, OPEN);
    expect(res.primary).toBe("partial");
    expect(res.fallback).toBe(1);
  });

  it("off when no Finnhub key is configured", async () => {
    const { f } = mockFetch([["yahoo.com", () => yahooOk(10, 9, OPEN - 60_000)]]);
    const res = await getQuotes(["SPY"], makeEnv(), f, OPEN);
    expect(res.primary).toBe("off");
  });
});
