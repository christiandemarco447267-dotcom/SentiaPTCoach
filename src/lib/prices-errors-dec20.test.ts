// Dec 20, 2026: last-known prices on open (#3) and crash/error reports (#2).
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadQuoteCache, noLivePriceMessage, parseQuoteResponse, QUOTE_CACHE_KEY, QUOTE_CACHE_MAX_AGE_MS, saveQuoteCache } from "./live-quotes";
import { buildPayload, scrubText } from "./error-report";

class MemStorage {
  map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  clear() {
    this.map.clear();
  }
  getItem(k: string) {
    return this.map.get(k) ?? null;
  }
  key(i: number) {
    return [...this.map.keys()][i] ?? null;
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
  setItem(k: string, v: string) {
    this.map.set(k, v);
  }
}
const mem = () => new MemStorage() as unknown as Storage;

const NOW = Date.UTC(2026, 11, 20, 20, 0, 0);
const TS = new Date(Date.UTC(2026, 11, 18, 21, 0, 0)).toISOString();
const live = parseQuoteResponse(
  {
    quotes: [
      { symbol: "AAPL", price: 210, previousClose: 200, change: 10, changePercent: 5, timestamp: TS, source: "finnhub", delayed: false },
      { symbol: "NVDA", price: 95, previousClose: 100, change: -5, changePercent: -5, timestamp: TS, source: "finnhub", delayed: false },
    ],
    marketState: "closed",
    asOf: new Date(NOW - 60_000).toISOString(),
  },
  ["AAPL", "NVDA"],
)!;

test("saved prices round-trip, keep day change, and are all labelled delayed", () => {
  const s = mem();
  saveQuoteCache(live, NOW, s);
  const back = loadQuoteCache(NOW + 60_000, s);
  assert.deepEqual(back?.quotes.map((q) => q.symbol), ["AAPL", "NVDA"]);
  assert.ok(back?.quotes.every((q) => q.source === "delayed"));
  const a = back!.quotes[0]!;
  assert.equal(a.price, 210);
  assert.equal(a.previousClose, 200);
  assert.equal(a.change, 10);
  assert.equal(a.changePercent, 5);
  assert.equal(a.provider, "finnhub");
  assert.equal(a.asOf, TS);
  assert.equal(back?.marketState, "closed");
});

test("saved prices merge with older symbols, newest first", () => {
  const s = mem();
  saveQuoteCache(live, NOW, s);
  const msft = parseQuoteResponse({ quotes: [{ symbol: "MSFT", price: 400, previousClose: 390, timestamp: TS }], marketState: "closed" }, ["MSFT"])!;
  saveQuoteCache(msft, NOW + 1000, s);
  assert.deepEqual(loadQuoteCache(NOW + 2000, s)?.quotes.map((q) => q.symbol), ["MSFT", "AAPL", "NVDA"]);
});

test("saved prices that are too old, corrupt, invalid or simulated are ignored", () => {
  const s = mem();
  saveQuoteCache(live, NOW, s);
  assert.equal(loadQuoteCache(NOW + QUOTE_CACHE_MAX_AGE_MS + 1, s), null);
  s.setItem(QUOTE_CACHE_KEY, "{not json");
  assert.equal(loadQuoteCache(NOW, s), null);
  s.setItem(QUOTE_CACHE_KEY, JSON.stringify({ v: 1, savedAt: NOW, marketState: "open", asOf: "x", quotes: [{ symbol: "AAPL", price: -1, previousClose: 1, asOf: TS }] }));
  assert.equal(loadQuoteCache(NOW, s), null);
  const demo = { ...live, quotes: live.quotes.map((q) => ({ ...q, source: "demo" as const })) };
  const s2 = mem();
  saveQuoteCache(demo, NOW, s2);
  assert.equal(loadQuoteCache(NOW, s2), null);
});

test("error reports scrub personal data and secrets", () => {
  const out = scrubText("bad login for a.b@example.com acct 123456789 url https://sentiacoach.com/app/?email=x token abcdefghijklmnopqrstuvwxyz0123456789");
  assert.doesNotMatch(out, /example\.com|123456789|email=x|abcdefghijklmnopqrstuvwxyz/);
});

test("error reports are compact, keep path + stack, and drop noise", () => {
  const p = buildPayload("error", new TypeError("Cannot read properties of undefined (reading 'price')"), "/app/portfolio/");
  assert.equal(p?.kind, "error");
  assert.equal(p?.message, "TypeError: Cannot read properties of undefined (reading 'price')");
  assert.equal(p?.path, "/app/portfolio/");
  assert.ok((p?.stack.length ?? 0) <= 1500);
  assert.equal(buildPayload("error", "ResizeObserver loop completed with undelivered notifications.", "/app/"), null);
  assert.equal(buildPayload("unhandledrejection", { message: "x" }, "/app/?q=1")?.path, "/");
  assert.equal(buildPayload("error", "", "/"), null);
});

test("a ticker with no live price gets a clear delisted/OTC message", () => {
  assert.equal(
    noLivePriceMessage("BPMI"),
    "No live price for BPMI. It may be delisted or only trade over-the-counter, which Sentia doesn't cover. Try a stock listed on NYSE or Nasdaq.",
  );
});
