// How the app decides WHAT to quote and WHO asks for it (pure parts are unit-tested in
// quotes-dec23.test.ts; the store wires them to the network in refreshMarket):
//  - requestSymbols: one priority list, trimmed in priority order (never alphabetically).
//  - createSequenceGuard: a slower, older reply never replaces a newer one.
//  - poller lease: with several Sentia tabs open, one visible tab polls the price service and
//    shares each answer with the others (BroadcastChannel), instead of every tab polling.
import { BENCHMARK_SYMBOL, DEMO_UNIVERSE } from "./market";
import { portfolioSymbols } from "./portfolio";
import type { LiveSnapshot } from "./live-quotes";
import type { AppState } from "./types";
import { isValidSymbol, normalizeSymbol } from "./validation";

/** The network feed on server builds (/api/market) is capped at 20. */
export const MAX_REQUEST_SYMBOLS = 20;

/**
 * Symbols to quote, most important first: the benchmark, open orders, active alerts, holdings,
 * symbols a screen asked for (e.g. the ticker typed on Trade), then watchlist, theses and the
 * built-in names. The list is trimmed to `limit` in that order, so an order or the benchmark is
 * never pushed out by a watchlist name that sorts earlier alphabetically.
 */
export function requestSymbols(state: AppState | null, limit: number = MAX_REQUEST_SYMBOLS, extras: readonly string[] = []): string[] {
  const universe = DEMO_UNIVERSE.map((entry) => entry.symbol);
  const extra = extras.map(normalizeSymbol).filter(Boolean);
  if (!state) return Array.from(new Set([BENCHMARK_SYMBOL, ...extra, ...universe])).slice(0, limit);
  const orderSymbols = state.orders.filter((o) => o.status === "open").map((o) => normalizeSymbol(o.symbol));
  const alertSymbols = state.alerts.filter((a) => a.status === "active").map((a) => normalizeSymbol(a.symbol));
  const held = portfolioSymbols(state);
  const watched = state.watchlist.map(normalizeSymbol);
  const thesisSymbols = state.theses.map((t) => normalizeSymbol(t.symbol));
  return Array.from(
    new Set([BENCHMARK_SYMBOL, ...orderSymbols, ...alertSymbols, ...held, ...extra, ...watched, ...thesisSymbols, ...universe]),
  ).slice(0, limit);
}

/** Hands out increasing request numbers; accept(n) is true only for a reply newer than every one accepted so far. */
export function createSequenceGuard() {
  let issued = 0;
  let accepted = 0;
  return {
    next(): number {
      issued += 1;
      return issued;
    },
    accept(n: number): boolean {
      if (n <= accepted) return false;
      accepted = n;
      return true;
    },
    /** True when a reply for request n can no longer be shown (a newer one was accepted). */
    stale(n: number): boolean {
      return n <= accepted;
    },
  };
}

// ---- one poller across tabs ------------------------------------------------------------------

export const POLLER_LEASE_KEY = "sentia.quotePoller.v1";
export const QUOTE_CHANNEL = "sentia-quotes";
export type PollerLease = { tab: string; until: number };

export function parseLease(raw: string | null): PollerLease | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<PollerLease>;
    return typeof v.tab === "string" && typeof v.until === "number" ? { tab: v.tab, until: v.until } : null;
  } catch {
    return null;
  }
}

/** This tab should poll when it holds the lease, or nobody holds a live one. */
export function shouldPoll(lease: PollerLease | null, tab: string, now: number): boolean {
  return !lease || lease.tab === tab || lease.until <= now;
}

/**
 * Try to take (or renew) the polling lease for `ms`. Returns true when this tab is the poller.
 * Without storage (private mode) every tab polls, as before.
 */
export function claimPollerLease(storage: Storage | null, tab: string, now: number, ms: number): boolean {
  if (!storage) return true;
  try {
    const lease = parseLease(storage.getItem(POLLER_LEASE_KEY));
    if (!shouldPoll(lease, tab, now)) return false;
    storage.setItem(POLLER_LEASE_KEY, JSON.stringify({ tab, until: now + ms } satisfies PollerLease));
    // Two tabs can race on the write: the one whose id stuck is the poller.
    return parseLease(storage.getItem(POLLER_LEASE_KEY))?.tab === tab;
  } catch {
    return true;
  }
}

/** Give the lease up (tab hidden or closed) so another visible tab takes over at once. */
export function releasePollerLease(storage: Storage | null, tab: string): void {
  if (!storage) return;
  try {
    if (parseLease(storage.getItem(POLLER_LEASE_KEY))?.tab === tab) storage.removeItem(POLLER_LEASE_KEY);
  } catch {
    // ignore
  }
}

/** Symbols this tab needs that the poller's last shared answer did not ask for. */
export function uncoveredSymbols(needed: readonly string[], covered: ReadonlySet<string>): string[] {
  return needed.filter((s) => !covered.has(s));
}

// ---- tickers a screen asks to have quoted (F14) -----------------------------------------------

/** At most this many extra tickers screens can ask for at once (a watchlist's worth plus a typed one). */
export const MAX_WATCHED_EXTRAS = 60;

/**
 * Reference-counted set of tickers screens asked to have quoted: the ticker typed in any ticker box
 * (Trade, Watchlist, Thesis, Markets) and the lists a screen shows. Two screens asking for the same
 * ticker keep it until both stop; the newest asks are kept when there are more than `max`.
 */
export function createQuoteWatchers(onChange: (symbols: string[]) => void, max: number = MAX_WATCHED_EXTRAS) {
  const counts = new Map<string, number>();
  let last = "";
  const publish = () => {
    const list = [...counts.keys()].slice(-max);
    const key = list.join(",");
    if (key === last) return;
    last = key;
    onChange(list);
  };
  return {
    /** Start asking for these tickers. Returns the function that stops (call it once). */
    watch(raw: readonly string[]): () => void {
      const symbols = [...new Set(raw.map(normalizeSymbol))].filter((s) => isValidSymbol(s));
      if (symbols.length === 0) return () => undefined;
      for (const s of symbols) {
        const n = counts.get(s) ?? 0;
        // Re-insert so the newest ask is last (kept first when trimming to `max`).
        counts.delete(s);
        counts.set(s, n + 1);
      }
      publish();
      let stopped = false;
      return () => {
        if (stopped) return;
        stopped = true;
        for (const s of symbols) {
          const n = counts.get(s) ?? 0;
          if (n <= 1) counts.delete(s);
          else counts.set(s, n - 1);
        }
        publish();
      };
    },
    symbols(): string[] {
      return [...counts.keys()].slice(-max);
    },
  };
}

// ---- top-up: price a newly asked-for ticker without re-asking for everything -----------------

/** A top-up asks for at most one request's worth of tickers (the price service takes 25 at a time). */
export const MAX_TOP_UP = 25;

/**
 * When a screen asks for a few new tickers shortly after a full refresh, only those are fetched and
 * merged into the last answer (fewer requests against the per-visitor limit). Returns the tickers to
 * fetch, an empty list when the last answer already covers everything, or null when a full refresh
 * is needed (no recent answer, or too many new tickers).
 */
export function topUpSymbols(needed: readonly string[], last: { snapshot: LiveSnapshot; at: number } | null, now: number, maxAgeMs: number): string[] | null {
  if (!last || now - last.at > maxAgeMs || now < last.at) return null;
  const covered = new Set([...last.snapshot.quotes.map((q) => q.symbol), ...last.snapshot.missing]);
  const fresh = uncoveredSymbols(needed, covered);
  return fresh.length <= MAX_TOP_UP ? fresh : null;
}

/** The last answer with a top-up's prices (and still-missing tickers) merged in. */
export function mergeTopUp(base: LiveSnapshot, add: LiveSnapshot, asked: readonly string[]): LiveSnapshot {
  const askedSet = new Set(asked);
  return {
    ...base,
    quotes: [...base.quotes.filter((q) => !askedSet.has(q.symbol)), ...add.quotes],
    missing: [...base.missing.filter((s) => !askedSet.has(s)), ...add.missing.filter((s) => askedSet.has(s))],
  };
}
