import { beforeEach, describe, expect, it } from "vitest";
import { handle, setQuoteBoardStoreForTests } from "../src/index";
import { clearQuoteCache, getQuotes, type QuoteBoard, type QuoteBoardStore } from "../src/quote";
import { ctx, jsonRes, makeEnv, mockFetch } from "./helpers";

const OPEN = Date.parse("Wed 2026-10-28 2:00 PM EDT (UTC-04:00)");
const finnhubOk = (c: number, pc: number, t: number) => jsonRes({ c, d: c - pc, dp: ((c - pc) / pc) * 100, pc, t: Math.floor(t / 1000) });

/** Stands in for the Cache API board shared by every Worker instance in a data center. */
class FakeBoard implements QuoteBoardStore {
  board: QuoteBoard | null = null;
  reads = 0;
  writes = 0;
  async read() {
    this.reads += 1;
    return this.board ? (JSON.parse(JSON.stringify(this.board)) as QuoteBoard) : null;
  }
  async write(b: QuoteBoard) {
    this.writes += 1;
    this.board = JSON.parse(JSON.stringify(b)) as QuoteBoard;
  }
}

beforeEach(() => {
  clearQuoteCache();
  setQuoteBoardStoreForTests(undefined);
});

describe("shared quote board", () => {
  it("lets a second instance reuse prices fetched by the first (one Finnhub call per symbol per TTL)", async () => {
    const board = new FakeBoard();
    const env = makeEnv({ FINNHUB_API_KEY: "k" });
    const { f, calls } = mockFetch([
      ["market-status", () => jsonRes({ isOpen: true, session: "regular" })],
      ["finnhub.io/api/v1/quote", () => finnhubOk(100, 98, OPEN)],
    ]);
    const first = await getQuotes(["AAPL", "MSFT"], env, f, OPEN, { board });
    expect(first.cache.fetched).toBe(2);
    expect(board.writes).toBe(1);

    clearQuoteCache(); // a different Worker instance: empty memory, same data center
    const second = await getQuotes(["AAPL", "MSFT"], env, f, OPEN + 5_000, { board });
    expect(second.cache.shared).toBe(2);
    expect(second.cache.fetched).toBe(0);
    expect(second.quotes.map((q) => q.price)).toEqual([100, 100]);
    expect(second.marketState).toBe("open");
    expect(calls.filter((c) => c.url.includes("finnhub.io/api/v1/quote")).length).toBe(2);
    expect(calls.filter((c) => c.url.includes("market-status")).length).toBe(1);
    // Nothing new learned → no second board write.
    expect(board.writes).toBe(1);
    // Day change survives the cache (PR #44 day % / total %).
    expect(second.quotes[0]).toMatchObject({ previousClose: 98, change: 2, changePercent: 2.04 });
  });

  it("refetches after the TTL and keeps other symbols on the board", async () => {
    const board = new FakeBoard();
    const env = makeEnv({ FINNHUB_API_KEY: "k" });
    let price = 100;
    const { f } = mockFetch([
      ["market-status", () => jsonRes({ isOpen: true })],
      ["finnhub.io/api/v1/quote", () => finnhubOk(price, 99, OPEN)],
    ]);
    await getQuotes(["AAPL", "NVDA"], env, f, OPEN, { board });
    clearQuoteCache();
    price = 101;
    const later = await getQuotes(["AAPL"], env, f, OPEN + 20_000, { board });
    expect(later.cache.fetched).toBe(1);
    expect(later.quotes[0]?.price).toBe(101);
    expect(Object.keys(board.board?.quotes ?? {}).sort()).toEqual(["AAPL", "NVDA"]);
  });

  it("answers from memory with no board read at all", async () => {
    const board = new FakeBoard();
    const env = makeEnv({ FINNHUB_API_KEY: "k" });
    const { f } = mockFetch([
      ["market-status", () => jsonRes({ isOpen: true })],
      ["finnhub.io/api/v1/quote", () => finnhubOk(50, 49, OPEN)],
    ]);
    await getQuotes(["SPY"], env, f, OPEN, { board });
    const reads = board.reads;
    const again = await getQuotes(["SPY"], env, f, OPEN + 1_000, { board });
    expect(again.cache.memory).toBe(1);
    expect(board.reads).toBe(reads);
  });

  it("falls back to the last-known price (labelled delayed) when Finnhub is rate-limited and Yahoo fails", async () => {
    const board = new FakeBoard();
    const env = makeEnv({ FINNHUB_API_KEY: "k" });
    const ok = mockFetch([
      ["market-status", () => jsonRes({ isOpen: true })],
      ["finnhub.io/api/v1/quote", () => finnhubOk(200, 190, OPEN)],
    ]);
    await getQuotes(["TSLA"], env, ok.f, OPEN, { board });
    clearQuoteCache();
    const limited = mockFetch([
      ["market-status", () => jsonRes({}, 429)],
      ["finnhub.io/api/v1/quote", () => jsonRes({ error: "API limit reached" }, 429)],
      ["yahoo.com", () => jsonRes({}, 500)],
    ]);
    const res = await getQuotes(["TSLA"], env, limited.f, OPEN + 60_000, { board });
    expect(res.errors).toEqual([]);
    expect(res.quotes[0]).toMatchObject({ symbol: "TSLA", price: 200, delayed: true });
    expect(res.cache.stale).toBe(1);
  });

  it("never invents a price when there is no last-known one", async () => {
    const env = makeEnv({ FINNHUB_API_KEY: "k" });
    const { f } = mockFetch([
      ["market-status", () => jsonRes({ isOpen: true })],
      ["finnhub.io/api/v1/quote", () => jsonRes({}, 429)],
      ["yahoo.com", () => jsonRes({}, 500)],
    ]);
    const res = await getQuotes(["AMZN"], env, f, OPEN, { board: new FakeBoard() });
    expect(res.quotes).toEqual([]);
    expect(res.errors.map((e) => e.symbol)).toEqual(["AMZN"]);
  });

  it("/quote reports cache use in a header and writes the board after the response", async () => {
    const board = new FakeBoard();
    setQuoteBoardStoreForTests(board);
    const deferred: Promise<unknown>[] = [];
    const myCtx = { waitUntil: (p: Promise<unknown>) => void deferred.push(p) };
    const { f } = mockFetch([
      ["market-status", () => jsonRes({ isOpen: true })],
      ["finnhub.io/api/v1/quote", () => finnhubOk(10, 9, OPEN)],
    ]);
    const res = await handle(new Request("https://api.test/quote?symbols=SPY,QQQ"), makeEnv({ FINNHUB_API_KEY: "k" }), myCtx, f, OPEN);
    expect(res.status).toBe(200);
    expect(res.headers.get("X-Quote-Cache")).toBe("memory=0;shared=0;fetched=2;stale=0");
    const body = (await res.json()) as { quotes: unknown[]; cache?: unknown };
    expect(body.quotes).toHaveLength(2);
    expect(body.cache).toBeUndefined();
    await Promise.all(deferred);
    expect(board.writes).toBe(1);
    void ctx;
  });
});

describe("tickers we can't price (delisted / OTC-only)", () => {
  const bpmiRoutes = (searchRows: unknown[]) =>
    mockFetch([
      ["finnhub.io/api/v1/search", () => jsonRes({ result: searchRows })],
      ["market-status", () => jsonRes({ isOpen: true })],
      ["finnhub.io/api/v1/quote?symbol=BPMI", () => jsonRes({ c: 0, d: null, dp: null, h: 0, l: 0, o: 0, pc: 0, t: 0 })],
      ["finnhub.io/api/v1/quote?symbol=BPMX", () => finnhubOk(12, 11, OPEN)],
      ["yahoo.com/v8/finance/chart/BPMI", () => jsonRes({ chart: { result: null, error: { code: "Not Found" } } }, 404)],
    ]);

  it("drops search suggestions that have no price, keeps ones that do", async () => {
    const { f } = bpmiRoutes([
      { symbol: "BPMI", displaySymbol: "BPMI", description: "BPM INC", type: "Common Stock" },
      { symbol: "BPMX", displaySymbol: "BPMX", description: "PRICEABLE CO", type: "Common Stock" },
    ]);
    const res = await handle(new Request("https://api.test/search?q=bpm"), makeEnv({ FINNHUB_API_KEY: "k" }), ctx, f, OPEN);
    expect(await res.json()).toEqual({ results: [{ symbol: "BPMX", name: "PRICEABLE CO" }] });
  });

  it("remembers a no-data ticker and stops asking the providers for a while", async () => {
    const env = makeEnv({ FINNHUB_API_KEY: "k" });
    const { f, calls } = bpmiRoutes([]);
    const first = await getQuotes(["BPMI"], env, f, OPEN);
    expect(first.quotes).toEqual([]);
    const n = calls.length;
    const again = await getQuotes(["BPMI"], env, f, OPEN + 30_000);
    expect(again.errors[0]?.error).toMatch(/delisted|OTC/);
    expect(calls.length).toBe(n);
  });

  it("does not blacklist a ticker just because Finnhub was rate-limited", async () => {
    const env = makeEnv({ FINNHUB_API_KEY: "k" });
    const { f } = mockFetch([
      ["market-status", () => jsonRes({ isOpen: true })],
      ["finnhub.io/api/v1/quote", () => jsonRes({}, 429)],
      ["yahoo.com", () => jsonRes({}, 500)],
    ]);
    await getQuotes(["AAPL"], env, f, OPEN);
    const ok = mockFetch([
      ["market-status", () => jsonRes({ isOpen: true })],
      ["finnhub.io/api/v1/quote", () => finnhubOk(200, 199, OPEN)],
    ]);
    const res = await getQuotes(["AAPL"], env, ok.f, OPEN + 61_000);
    expect(res.quotes[0]?.price).toBe(200);
  });
});
