// F14 (Dec 23, 2026 assessment, part 2): every screen that lists or takes tickers gets them priced,
// not just the Trade screen.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { buy, createInitialState, startFresh } from "./storage";
import { toggleWatch } from "./alerts";
import { MAX_LIVE_SYMBOLS } from "./live-quotes";
import { createQuoteWatchers, MAX_TOP_UP, MAX_WATCHED_EXTRAS, mergeTopUp, requestSymbols, topUpSymbols } from "./quote-feed";
import type { LiveSnapshot } from "./live-quotes";
import type { AppState } from "./types";

function tickers(n: number, prefix = ""): string[] {
  const out: string[] = [];
  for (let i = 0; out.length < n; i += 1) {
    const sym = `${prefix}${String.fromCharCode(65 + (Math.floor(i / 676) % 26))}${String.fromCharCode(65 + (Math.floor(i / 26) % 26))}${String.fromCharCode(65 + (i % 26))}`;
    if (sym !== "SPY") out.push(sym);
  }
  return out;
}

function bigPortfolio(): AppState {
  let s = startFresh(createInitialState(), 10_000_000);
  for (const sym of tickers(200, "Q")) s = buy(s, { symbol: sym, shares: 1, price: 1 });
  return s;
}

test("F14: watchers are reference-counted: two screens asking for one ticker keep it until both stop", () => {
  const seen: string[][] = [];
  const w = createQuoteWatchers((list) => seen.push(list));
  const stopA = w.watch(["crwd"]);
  const stopB = w.watch(["CRWD", "NET"]);
  assert.deepEqual(w.symbols(), ["CRWD", "NET"]);
  stopA();
  assert.deepEqual(w.symbols(), ["CRWD", "NET"]);
  stopA(); // a second call does nothing
  assert.deepEqual(w.symbols(), ["CRWD", "NET"]);
  stopB();
  assert.deepEqual(w.symbols(), []);
  // Only real changes are published.
  assert.deepEqual(seen, [["CRWD"], ["CRWD", "NET"], []]);
});

test("F14: invalid tickers are ignored and the newest asks are kept past the cap", () => {
  const w = createQuoteWatchers(() => undefined, 3);
  assert.equal(typeof w.watch(["", "not a ticker!"]), "function");
  assert.deepEqual(w.symbols(), []);
  w.watch(["AAA", "BBB", "CCC"]);
  w.watch(["DDD"]);
  assert.deepEqual(w.symbols(), ["BBB", "CCC", "DDD"]);
  assert.ok(MAX_WATCHED_EXTRAS >= 50 + 1, "a full watchlist plus a typed ticker fits");
});

test("F14: a newly added watchlist name is priced even with a full 200-holding portfolio", () => {
  let s = bigPortfolio();
  for (const sym of tickers(49, "W")) s = toggleWatch(s, sym);
  s = toggleWatch(s, "CRWD");
  const watching = createQuoteWatchers(() => undefined);
  watching.watch(s.watchlist);
  watching.watch(["NET"]); // typed in the watchlist's ticker box
  const list = requestSymbols(s, MAX_LIVE_SYMBOLS, watching.symbols());
  assert.ok(list.includes("CRWD"));
  assert.ok(list.includes("NET"));
  assert.ok(list.length <= MAX_LIVE_SYMBOLS);
});

test("F14: every ticker box and every list screen asks for its prices", () => {
  const read = (f: string) => readFileSync(path.join(process.cwd(), "src/components", f), "utf8");
  // The shared ticker box asks for what's typed; every screen with a ticker box uses it.
  assert.match(read("symbol-search.tsx"), /useQuoteWatch\(query, 400\)/);
  for (const f of ["trade-view.tsx", "watchlist-view.tsx", "thesis-view.tsx", "markets-view.tsx"]) {
    assert.match(read(f), /<SymbolSearch/, f);
    assert.match(read(f), /useQuoteWatch\(/, f);
  }
});

const q = (symbol: string, price: number) => ({ symbol, price, previousClose: price, change: 0, changePercent: 0, source: "live" as const, asOf: "2026-12-23T15:00:00.000Z" });

test("F14: a newly typed ticker is fetched on its own and merged, not by re-asking for everything", () => {
  const snapshot: LiveSnapshot = { quotes: [q("SPY", 500), q("AAPL", 200)], missing: ["ZZZZ"], marketState: "open", asOf: "2026-12-23T15:00:00.000Z" };
  const last = { snapshot, at: 1_000_000 };
  assert.deepEqual(topUpSymbols(["SPY", "AAPL", "ZZZZ", "CRWD"], last, 1_005_000, 15_000), ["CRWD"]);
  assert.deepEqual(topUpSymbols(["SPY", "AAPL"], last, 1_005_000, 15_000), [], "nothing new");
  assert.equal(topUpSymbols(["CRWD"], last, 1_020_000, 15_000), null, "last answer too old: full refresh");
  assert.equal(topUpSymbols(["CRWD"], null, 1_005_000, 15_000), null, "no answer yet: full refresh");
  assert.equal(topUpSymbols(tickers(MAX_TOP_UP + 1, "T"), last, 1_005_000, 15_000), null, "too many new: full refresh");
  const merged = mergeTopUp(snapshot, { quotes: [q("CRWD", 380)], missing: ["NOPE"], marketState: "open", asOf: "2026-12-23T15:00:05.000Z" }, ["CRWD", "NOPE"]);
  assert.deepEqual(merged.quotes.map((x) => x.symbol), ["SPY", "AAPL", "CRWD"]);
  assert.deepEqual(merged.missing, ["ZZZZ", "NOPE"]);
  assert.equal(merged.asOf, snapshot.asOf);
});
