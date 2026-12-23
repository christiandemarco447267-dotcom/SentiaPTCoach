// Dec 23, 2026 assessment fixes: price quotes, pending orders, alerts and background checks.
// Each test reproduces one finding (F-numbers from the Sentia product assessment).
import { test } from "node:test";
import assert from "node:assert/strict";
import { probeSentiaCoachApi } from "./api-config";
import { checkAlerts } from "./alerts";
import { addAlert } from "./alerts";
import { livePoint, maybeRecordSnapshot } from "./benchmark";
import { feedChangeNotice } from "./feed-notice";
import {
  canFillOrder,
  fetchLiveQuotes,
  isQuotableSymbol,
  loadQuoteCache,
  MAX_LIVE_SYMBOLS,
  ORDER_QUOTE_MAX_AGE_MS,
  parseQuoteResponse,
  QUOTE_CACHE_KEY,
  saveQuoteCache,
  snapshotFromShared,
} from "./live-quotes";
import { marketStatusNow } from "./market";
import { MARKET_EARLY_CLOSES, MARKET_HOLIDAYS, sessionFromClock } from "./market-calendar";
import { processMarketTick } from "./market-tick";
import { placeOrder } from "./orders";
import { summarizePortfolio, unpricedNote } from "./portfolio";
import { pushPayloadAlerts } from "./push";
import { claimPollerLease, createSequenceGuard, POLLER_LEASE_KEY, releasePollerLease, requestSymbols, uncoveredSymbols } from "./quote-feed";
import { buy, createInitialState, startFresh } from "./storage";
import { AppStateSchema, type AppState, type Quote } from "./types";
import { LIMITS } from "./validation";

const NOW = Date.parse("2026-12-22T16:00:00Z"); // Tue Dec 22, 2026, 11:00 AM ET (market open)
const iso = (ms: number) => new Date(ms).toISOString();
const live = (symbol: string, price: number, ageMs = 30_000, source: Quote["source"] = "live"): Quote => ({
  symbol,
  price,
  previousClose: price,
  changePercent: 0,
  source,
  asOf: iso(NOW - ageMs),
  provider: "finnhub",
});
const demo = (symbol: string, price: number): Quote => ({ symbol, price, previousClose: price, changePercent: 0, source: "demo" });

class MemStorage {
  map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  clear() {
    this.map.clear();
  }
  getItem(k: string) {
    return this.map.has(k) ? this.map.get(k)! : null;
  }
  key(i: number) {
    return [...this.map.keys()][i] ?? null;
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
  setItem(k: string, v: string) {
    this.map.set(k, String(v));
  }
}
const mem = () => new MemStorage() as unknown as Storage;

/** Letters-only tickers AAA, AAB, … (valid everywhere). */
function tickers(n: number, prefix = ""): string[] {
  const out: string[] = [];
  for (let i = 0; out.length < n; i += 1) {
    const a = String.fromCharCode(65 + (Math.floor(i / 676) % 26));
    const b = String.fromCharCode(65 + (Math.floor(i / 26) % 26));
    const c = String.fromCharCode(65 + (i % 26));
    const sym = `${prefix}${a}${b}${c}`;
    if (sym !== "SPY") out.push(sym);
  }
  return out;
}

function cashAccount(cash = 1_000_000): AppState {
  return startFresh(createInitialState(), cash);
}

function withHoldings(n: number, prefix = "Q"): AppState {
  let s = cashAccount();
  for (const sym of tickers(n, prefix)) s = buy(s, { symbol: sym, shares: 1, price: 1 });
  return s;
}

// ---- F11 / F57: pending orders act only on real, current prices -------------------------------

test("F11: a pending order never fills on a simulated (demo) price", () => {
  const s = placeOrder(cashAccount(), { symbol: "AAPL", side: "buy", type: "limit", shares: 1, triggerPrice: 200 });
  const r = processMarketTick(s, [demo("AAPL", 150), demo("SPY", 500)], NOW);
  assert.equal(r.fills.length, 0);
  assert.equal(r.state.orders[0]!.status, "open");
});

test("F57: a delayed or 25-minute-old price does not execute a pending buy; a current live one does", () => {
  const s = placeOrder(cashAccount(), { symbol: "AAPL", side: "buy", type: "limit", shares: 1, triggerPrice: 200 });
  const delayed = processMarketTick(s, [live("AAPL", 190, 25 * 60_000, "delayed"), live("SPY", 500)], NOW, { session: "open" });
  assert.equal(delayed.fills.length, 0, "delayed price");
  const old = processMarketTick(s, [live("AAPL", 190, 25 * 60_000, "live"), live("SPY", 500)], NOW, { session: "open" });
  assert.equal(old.fills.length, 0, "live-labelled but 25 minutes old");
  const closed = processMarketTick(s, [live("AAPL", 190), live("SPY", 500)], NOW, { session: "closed" });
  assert.equal(closed.fills.length, 0, "outside the regular session");
  const fresh = processMarketTick(s, [live("AAPL", 190), live("SPY", 500)], NOW, { session: "open" });
  assert.equal(fresh.fills.length, 1);
  assert.equal(fresh.fills[0]!.price, 190);
  assert.equal(canFillOrder(live("AAPL", 1, ORDER_QUOTE_MAX_AGE_MS + 1), NOW), false);
  assert.equal(canFillOrder(undefined, NOW), false);
});

test("F11: alerts never fire on simulated prices, but do on real (even delayed) ones", () => {
  const s = addAlert(cashAccount(), { symbol: "AAPL", direction: "above", price: 100 });
  assert.equal(processMarketTick(s, [demo("AAPL", 150)], NOW).alerts.length, 0);
  assert.equal(processMarketTick(s, [live("AAPL", 150, 60 * 60_000, "delayed")], NOW).alerts.length, 1);
});

// ---- F12: the benchmark and open orders always make the list ----------------------------------

test("F12: 100 holdings + a waiting order + watchlist: the benchmark and the order symbol are requested", () => {
  let s = withHoldings(100, "H");
  // Watchlist names that sort before the holdings alphabetically.
  s = { ...s, watchlist: tickers(10, "A") };
  s = placeOrder(s, { symbol: "ZZZ", side: "buy", type: "limit", shares: 1, triggerPrice: 1 });
  const list = requestSymbols(s, 100);
  assert.equal(list.length, 100);
  assert.equal(list[0], "SPY");
  assert.ok(list.includes("ZZZ"), "open order symbol is requested");
  const live250 = requestSymbols(s, MAX_LIVE_SYMBOLS);
  for (const sym of tickers(100, "H")) assert.ok(live250.includes(sym), `${sym} is requested`);
});

async function linkApi() {
  await probeSentiaCoachApi((async () => new Response(JSON.stringify({ ok: true }), { status: 200 })) as typeof fetch);
}

function fakeQuoteApi(opts: { failChunk?: number; calls?: string[][] } = {}): typeof fetch {
  let n = 0;
  return (async (url: string | URL | Request) => {
    const u = new URL(String(url));
    const symbols = (u.searchParams.get("symbols") ?? "").split(",");
    opts.calls?.push(symbols);
    n += 1;
    if (opts.failChunk === n) return new Response(JSON.stringify({ error: "boom" }), { status: 400 });
    const quotes = symbols.map((symbol) => ({ symbol, price: 10, previousClose: 9, timestamp: iso(NOW), source: "finnhub", delayed: false }));
    return new Response(JSON.stringify({ quotes, errors: [], marketState: "open", asOf: iso(NOW) }), { status: 200 });
  }) as typeof fetch;
}

test("F12: symbols past the cap are reported missing, never '0 missing'", async () => {
  await linkApi();
  const symbols = ["SPY", ...tickers(111, "H")];
  const snap = await fetchLiveQuotes(symbols, { fetchImpl: fakeQuoteApi(), max: 100 });
  assert.equal(snap.quotes.length, 100);
  assert.equal(snap.missing.length, 12);
  assert.ok(snap.quotes.some((q) => q.symbol === "SPY"), "priority order kept: the benchmark comes first");
});

// ---- F13: one failed group keeps the others ---------------------------------------------------

test("F13: a failed 25-symbol group only marks its own symbols missing", async () => {
  await linkApi();
  const symbols = tickers(30, "G");
  const snap = await fetchLiveQuotes(symbols, { fetchImpl: fakeQuoteApi({ failChunk: 2 }) });
  assert.equal(snap.quotes.length, 25, "the first group's 25 prices are kept");
  assert.deepEqual(snap.missing.sort(), symbols.slice(25).sort());
});

test("F13: a ticker the price service rejects (7 letters) is not sent and is reported missing", async () => {
  await linkApi();
  const calls: string[][] = [];
  assert.equal(isQuotableSymbol("ABCDEFG"), false);
  assert.equal(isQuotableSymbol("BRK.B"), true);
  const snap = await fetchLiveQuotes(["AAPL", "ABCDEFG", "MSFT"], { fetchImpl: fakeQuoteApi({ calls }) });
  assert.deepEqual(calls, [["AAPL", "MSFT"]]);
  assert.deepEqual(snap.missing, ["ABCDEFG"]);
  assert.equal(snap.quotes.length, 2);
});

// ---- F14: a ticker typed on Trade gets a price -----------------------------------------------

test("F14: a symbol a screen asks for is requested even when not held, watched or on an order", () => {
  const s = cashAccount();
  assert.ok(!requestSymbols(s, 20).includes("CRWD"));
  assert.ok(requestSymbols(s, 20, ["crwd"]).includes("CRWD"));
  assert.ok(requestSymbols(s, MAX_LIVE_SYMBOLS, ["CRWD"]).includes("CRWD"));
});

// ---- F15: a missing quote is unknown, not a loss ---------------------------------------------

test("F15: a holding without a quote is flagged, and the chart's live point is left out", () => {
  let s = cashAccount(100_000);
  s = buy(s, { symbol: "AAPL", shares: 1, price: 100 });
  const quotes = [live("SPY", 500), live("AAPL", 125)];
  const T = Date.now(); // the buy above is stamped with the real clock
  s = maybeRecordSnapshot(s, quotes, T);
  assert.equal(s.snapshots.length, 1);
  const full = summarizePortfolio(s, quotes);
  assert.equal(full.total, 100_025);
  assert.deepEqual(full.unpriced, []);
  assert.ok(livePoint(s, quotes, T + 60_000));
  const gap = [live("SPY", 500)];
  const partial = summarizePortfolio(s, gap);
  assert.deepEqual(partial.unpriced, ["AAPL"]);
  assert.equal(livePoint(s, gap, T + 60_000), null, "no fake drop to $100,000 on the chart");
  assert.match(unpricedNote(partial) ?? "", /1 price unavailable \(AAPL\)/);
  // The feed-change toast doesn't quote a value computed with a missing price either.
  const notice = feedChangeNotice(s, { feed: "demo", total: 100_000 }, { feed: "live", quotes: gap });
  assert.ok(notice && !/valued at/.test(notice.body));
});

// ---- F16: one step past a limit doesn't suppress the others ----------------------------------

test("F16: at 200 holdings, a fill needing a 201st is rejected and an unrelated alert still fires", () => {
  let s = withHoldings(LIMITS.maxHoldings, "H");
  assert.equal(s.holdings.length, 200);
  s = placeOrder(s, { symbol: "NEWCO", side: "buy", type: "limit", shares: 1, triggerPrice: 50 });
  s = addAlert(s, { symbol: "HAAA", direction: "above", price: 0.5 });
  const validate = (x: AppState) => {
    const p = AppStateSchema.safeParse(x);
    return p.success ? p.data : null;
  };
  const r = processMarketTick(s, [live("NEWCO", 40), live("HAAA", 2)], NOW, { session: "open", validate });
  assert.ok(AppStateSchema.safeParse(r.state).success, "the result is a valid account");
  assert.equal(r.alerts.length, 1, "the alert fired");
  assert.equal(r.state.holdings.length, 200);
  const order = r.state.orders.find((o) => o.symbol === "NEWCO")!;
  assert.equal(order.status, "rejected");
  assert.match(order.reason ?? "", /up to 200 different stocks/);
});

test("F16: a step that fails validation is skipped on its own", () => {
  const s = addAlert(cashAccount(), { symbol: "AAPL", direction: "above", price: 100 });
  let calls = 0;
  // Reject only the first changed state (the alert step): the snapshot step must still run.
  const validate = (x: AppState) => (calls++ === 0 ? null : x);
  const r = processMarketTick(s, [live("AAPL", 150), live("SPY", 500)], NOW, { validate });
  assert.equal(r.alerts.length, 0);
  assert.equal(r.state.alerts[0]!.status, "active");
  assert.equal(r.state.snapshots.length, 1);
});

// ---- F18: one poller across tabs -------------------------------------------------------------

test("F18: only one tab holds the polling lease; it passes on when released or expired", () => {
  const store = mem();
  assert.equal(claimPollerLease(store, "tab-a", NOW, 35_000), true);
  assert.equal(claimPollerLease(store, "tab-b", NOW + 1000, 35_000), false, "second tab waits");
  assert.equal(claimPollerLease(store, "tab-a", NOW + 15_000, 35_000), true, "the poller renews");
  assert.equal(claimPollerLease(store, "tab-b", NOW + 15_000 + 35_001, 35_000), true, "an expired lease passes on");
  releasePollerLease(store, "tab-b");
  assert.equal(store.getItem(POLLER_LEASE_KEY), null);
  assert.equal(claimPollerLease(null, "x", NOW, 1), true, "without storage every tab polls (as before)");
  assert.deepEqual(uncoveredSymbols(["SPY", "AAPL", "CRWD"], new Set(["SPY", "AAPL"])), ["CRWD"]);
});

test("F18: an answer shared by another tab is re-validated like an API answer", () => {
  const snap = parseQuoteResponse(
    { quotes: [{ symbol: "AAPL", price: 10, previousClose: 9, timestamp: iso(NOW), source: "finnhub", delayed: false }], marketState: "open", asOf: iso(NOW) },
    ["AAPL"],
  )!;
  const back = snapshotFromShared(JSON.parse(JSON.stringify({ snapshot: snap, symbols: ["AAPL", "SPY"] })));
  assert.equal(back?.snapshot.quotes[0]?.source, "live");
  assert.deepEqual(back?.symbols, ["AAPL", "SPY"]);
  assert.equal(snapshotFromShared({ snapshot: { quotes: [{ ...demo("AAPL", 1), asOf: iso(NOW) }], asOf: iso(NOW) }, symbols: [] }), null, "demo never comes back as live");
  assert.equal(snapshotFromShared("junk"), null);
});

// ---- F19: a slower reply never replaces a newer one ------------------------------------------

test("F19: replies are accepted only in request order", () => {
  const guard = createSequenceGuard();
  const first = guard.next();
  const second = guard.next();
  assert.equal(guard.accept(second), true, "the newer reply lands first");
  assert.equal(guard.accept(first), false, "the slower, older reply is dropped");
  assert.equal(guard.stale(first), true);
  const third = guard.next();
  assert.equal(guard.stale(third), false);
});

// ---- F53: one fresh save doesn't revive an old saved price ------------------------------------

test("F53: saving a new price for MSFT doesn't bring back an eight-day-old AAPL", () => {
  const s = mem();
  const day = 86_400_000;
  const aapl = parseQuoteResponse({ quotes: [{ symbol: "AAPL", price: 210, previousClose: 200, timestamp: iso(NOW) }], marketState: "closed", asOf: iso(NOW) }, ["AAPL"])!;
  saveQuoteCache(aapl, NOW, s);
  assert.equal(loadQuoteCache(NOW + 8 * day, s), null, "eight days old on its own: not shown");
  const later = NOW + 8 * day;
  const msft = parseQuoteResponse({ quotes: [{ symbol: "MSFT", price: 400, previousClose: 390, timestamp: iso(later) }], marketState: "closed", asOf: iso(later) }, ["MSFT"])!;
  saveQuoteCache(msft, later, s);
  assert.deepEqual(loadQuoteCache(later + 1000, s)?.quotes.map((q) => q.symbol), ["MSFT"]);
  // An older save (no per-price time) is judged by each price's own time.
  s.setItem(
    QUOTE_CACHE_KEY,
    JSON.stringify({ v: 1, savedAt: later, marketState: "closed", asOf: iso(later), quotes: [{ ...aapl.quotes[0], asOf: iso(NOW) }, { ...msft.quotes[0] }] }),
  );
  assert.deepEqual(loadQuoteCache(later + 1000, s)?.quotes.map((q) => q.symbol), ["MSFT"]);
});

// ---- F56: every active alert goes to background checking --------------------------------------

test("F56: 51 (and up to 100) active alerts are all sent for background checks", () => {
  let s = cashAccount();
  for (let i = 0; i < 51; i += 1) s = addAlert(s, { symbol: "AAPL", direction: "above", price: 100 + i });
  assert.equal(pushPayloadAlerts(s.alerts).length, 51);
  for (let i = 51; i < LIMITS.maxAlerts; i += 1) s = addAlert(s, { symbol: "MSFT", direction: "below", price: 1 + i });
  assert.equal(pushPayloadAlerts(s.alerts).length, LIMITS.maxAlerts);
  // A fired alert is not resent.
  const fired = checkAlerts(s, [live("AAPL", 1000)]).state;
  assert.equal(pushPayloadAlerts(fired.alerts).length, LIMITS.maxAlerts - 51);
});

// ---- F37: holidays and early closes without the market-status service -------------------------

test("F37: the clock knows NYSE holidays and 1 PM early closes", () => {
  const et = (s: string) => new Date(s);
  assert.equal(sessionFromClock(et("2026-12-25T17:00:00Z")), "closed", "Christmas, noon ET");
  assert.equal(sessionFromClock(et("2026-12-24T17:00:00Z")), "open", "Christmas Eve, noon ET");
  assert.equal(sessionFromClock(et("2026-12-24T19:00:00Z")), "post", "Christmas Eve, 2 PM ET: closed early");
  assert.equal(sessionFromClock(et("2026-12-23T19:00:00Z")), "open", "an ordinary Wednesday, 2 PM ET");
  assert.equal(sessionFromClock(et("2027-03-26T15:00:00Z")), "closed", "Good Friday 2027");
  assert.equal(marketStatusNow(et("2026-11-26T16:00:00Z")), "closed", "Thanksgiving");
  assert.equal(marketStatusNow(et("2026-11-27T19:00:00Z")), "closed", "day after Thanksgiving, 2 PM ET");
  assert.ok(MARKET_HOLIDAYS.has("2027-12-24") && MARKET_EARLY_CLOSES.has("2026-12-24"));
});
