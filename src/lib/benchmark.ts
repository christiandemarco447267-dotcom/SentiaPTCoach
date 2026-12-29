// "You vs. S&P 500": portfolio value snapshots, a time-weighted index, and stats (pure; unit-tested).
import { STARTER_REBALANCE_NOTE } from "./biases";
import { BENCHMARK_SYMBOL } from "./market";
import { quoteMap, round2, summarizePortfolio } from "./portfolio";
import { commit } from "./storage";
import type { AppState, PerfSnapshot, Quote, Transaction } from "./types";
import { LIMITS, normalizeSymbol } from "./validation";

/** At most one periodic snapshot per this interval while the app is open (trades always snapshot). */
export const SNAPSHOT_INTERVAL_MS = 5 * 60_000;

const ms = (iso: string) => new Date(iso).getTime();

function isFlow(tx: Transaction): boolean {
  return tx.type === "deposit" || tx.type === "withdraw";
}

function isActivity(tx: Transaction): boolean {
  return tx.type === "buy" || tx.type === "sell" || isFlow(tx);
}

/** Net deposits − withdrawals strictly after `sinceIso` (up to now). */
export function netFlowSince(transactions: Transaction[], sinceIso: string | null): number {
  if (!sinceIso) return 0;
  const since = ms(sinceIso);
  let flow = 0;
  for (const tx of transactions) {
    if (!isFlow(tx) || ms(tx.createdAt) <= since) continue;
    flow += tx.type === "deposit" ? tx.amount : -tx.amount;
  }
  return round2(flow);
}

/** One period's growth from the flows (deposits/withdrawals are removed so cash added isn't a gain). */
function periodGrowth(prev: PerfSnapshot, cur: PerfSnapshot): number | null {
  const growth = prev.value > 0 ? (cur.value - cur.flow) / prev.value : 1;
  // A non-positive ratio can only come from inconsistent data; never let it wreck the index.
  return Number.isFinite(growth) && growth > 0 ? growth : null;
}

/**
 * Growth from `prev` to `cur`: the ratio of their saved time-weighted index when both carry one
 * (exact even after the points between them were thinned out), else computed from the flows.
 */
function growthBetween(prev: PerfSnapshot, cur: PerfSnapshot): number | null {
  if (prev.idx && cur.idx && snapshotFeed(prev) === snapshotFeed(cur)) return cur.idx / prev.idx;
  return periodGrowth(prev, cur);
}

/** Give every snapshot its time-weighted index (kept ones untouched), chained from the first. */
export function withIndex(snapshots: PerfSnapshot[]): PerfSnapshot[] {
  if (snapshots.every((p) => p.idx)) return snapshots;
  const out: PerfSnapshot[] = [];
  for (const [i, cur] of snapshots.entries()) {
    if (cur.idx) {
      out.push(cur);
      continue;
    }
    const prev = out[i - 1];
    if (!prev || snapshotFeed(prev) !== snapshotFeed(cur)) {
      out.push({ ...cur, idx: 100 });
      continue;
    }
    const g = periodGrowth(prev, cur) ?? 1;
    out.push({ ...cur, idx: (prev.idx ?? 100) * g });
  }
  return out;
}

/**
 * Keep history bounded without changing what it says. Points of an earlier price feed go first
 * (charts only show the current feed's run, so they can't come back); then the older half of the
 * current run is thinned by dropping every other point, its first point always kept. Each point
 * keeps its time-weighted index (`idx`), so a return measured across a thinned stretch stays the
 * same (F02: a deposit no longer looks like it was invested earlier). A dropped point's cash flow
 * is still carried into the next kept point for anything that reads flows.
 */
export function capSnapshots(snapshots: PerfSnapshot[], max: number = LIMITS.maxSnapshots): PerfSnapshot[] {
  if (snapshots.length <= max) return snapshots;
  let list = withIndex(snapshots);
  const current = feedSegment(list);
  if (current.length < list.length) list = current;
  while (list.length > max) {
    const half = Math.max(2, Math.floor(list.length / 2));
    const [head, ...rest] = list;
    if (!head) break;
    const out: PerfSnapshot[] = [head];
    let carry = 0;
    for (const [j, point] of rest.entries()) {
      const i = j + 1;
      if (i < half && i % 2 === 1) {
        carry += point.flow;
        continue;
      }
      out.push(carry ? { ...point, flow: round2(point.flow + carry) } : point);
      carry = 0;
    }
    if (out.length >= list.length) break; // safety: no progress
    list = out;
  }
  return list;
}

export type FeedKind = "live" | "demo";

/** The feed a snapshot was valued with (older snapshots predate real prices and were simulated). */
export function snapshotFeed(snapshot: Pick<PerfSnapshot, "src">): FeedKind {
  return snapshot.src ?? "demo";
}

/** "live" when the quotes are real (live or delayed), else "demo". */
export function quotesFeed(quotes: Pick<Quote, "source">[]): FeedKind {
  return quotes.some((q) => q.source !== "demo") ? "live" : "demo";
}

/**
 * Snapshots from the current price feed only: the trailing run that shares the
 * newest snapshot's feed. Simulated and real prices are never chained into one
 * performance line (that would show a fake jump when the feed changes).
 */
export function feedSegment(snapshots: PerfSnapshot[]): PerfSnapshot[] {
  const last = snapshots[snapshots.length - 1];
  if (!last) return snapshots;
  const feed = snapshotFeed(last);
  let start = snapshots.length - 1;
  while (start > 0) {
    const before = snapshots[start - 1];
    if (!before || snapshotFeed(before) !== feed) break;
    start -= 1;
  }
  return start === 0 ? snapshots : snapshots.slice(start);
}

/** Is a new snapshot due? (none yet, the interval elapsed, or there was account activity since the last one) */
export function snapshotDue(state: AppState, now: number, feed?: FeedKind): boolean {
  const last = state.snapshots[state.snapshots.length - 1];
  if (!last) return true;
  // A change of price feed starts a fresh segment right away.
  if (feed && snapshotFeed(last) !== feed) return true;
  const lastT = ms(last.t);
  if (now - lastT >= SNAPSHOT_INTERVAL_MS) return true;
  return state.transactions.some((tx) => isActivity(tx) && ms(tx.createdAt) > lastT);
}

/**
 * Record a snapshot of total portfolio value and the SPY price when one is due.
 * Skips (returns the same state) when SPY or any held symbol has no quote yet,
 * so a half-loaded feed never records a misleading value.
 */
export function maybeRecordSnapshot(state: AppState, quotes: Quote[], now: number = Date.now()): AppState {
  const feed = quotesFeed(quotes);
  if (!snapshotDue(state, now, feed)) return state;
  // Never value one snapshot with a mix of simulated and real prices.
  if (quotes.some((q) => (q.source === "demo") !== (feed === "demo"))) return state;
  const prices = quoteMap(quotes);
  const spy = prices.get(BENCHMARK_SYMBOL);
  if (!spy || !(spy.price > 0)) return state;
  if (state.holdings.some((h) => !prices.has(normalizeSymbol(h.symbol)))) return state;

  const summary = summarizePortfolio(state, quotes);
  const last = state.snapshots[state.snapshots.length - 1];
  // Never stamp a snapshot before activity it already includes (e.g. a fill made a moment ago).
  const latestActivity = state.transactions.reduce((m, tx) => (isActivity(tx) ? Math.max(m, ms(tx.createdAt)) : m), 0);
  const sameFeed = last && snapshotFeed(last) === feed;
  const snapshot: PerfSnapshot = {
    t: new Date(Math.max(now, latestActivity)).toISOString(),
    value: round2(summary.total),
    spy: spy.price,
    // The first point of a new feed segment is its own baseline (flows before it don't apply).
    flow: last && sameFeed ? netFlowSince(state.transactions, last.t) : 0,
    src: feed,
  };
  // Its time-weighted index, chained from the previous point (100 at the start of a feed run).
  const prevIdx = last && sameFeed ? (withIndex(state.snapshots)[state.snapshots.length - 1]?.idx ?? 100) : null;
  const growth = last && sameFeed ? (periodGrowth(last, snapshot) ?? 1) : 1;
  snapshot.idx = prevIdx === null ? 100 : prevIdx * growth;
  return commit({ ...state, snapshots: capSnapshots([...state.snapshots, snapshot]) });
}

export type BenchmarkPoint = {
  t: string;
  portfolio: number;
  spy: number;
  /** "If you never sold" ghost index (see neverSoldIndex); absent when there's nothing to compare. */
  ghost?: number;
};

/**
 * Both lines indexed to 100 at the first snapshot (the account start for this
 * feature). The portfolio line is time-weighted: deposits and withdrawals are
 * removed from each period's return so adding cash doesn't look like a gain.
 * Pass `live` to append an unsaved "right now" point.
 */
export function benchmarkSeries(snapshots: PerfSnapshot[], live?: PerfSnapshot | null): BenchmarkPoint[] {
  const all = live ? [...snapshots, live] : snapshots;
  if (all.length === 0) return [];
  const [first, ...rest] = all;
  if (!first) return [];
  const points: BenchmarkPoint[] = [{ t: first.t, portfolio: 100, spy: 100 }];
  let index = 100;
  let prev = first;
  for (const cur of rest) {
    const growth = growthBetween(prev, cur);
    if (growth !== null) index *= growth;
    points.push({ t: cur.t, portfolio: index, spy: (cur.spy / first.spy) * 100 });
    prev = cur;
  }
  return points;
}

/** Largest peak-to-trough fall of an index series, as a positive percentage. */
export function maxDrawdownPct(values: number[]): number {
  let peak = -Infinity;
  let worst = 0;
  for (const v of values) {
    if (v > peak) peak = v;
    if (peak > 0) worst = Math.max(worst, ((peak - v) / peak) * 100);
  }
  return worst;
}

/** |realized P/L| below half a cent is break-even: neither a win nor a loss. */
export const BREAKEVEN_EPSILON = 0.005;

export type TradeOutcome = "win" | "loss" | "breakeven";

export function tradeOutcome(realizedGain: number | undefined): TradeOutcome {
  const g = realizedGain ?? 0;
  if (Math.abs(g) < BREAKEVEN_EPSILON) return "breakeven";
  return g > 0 ? "win" : "loss";
}

/**
 * `closed` counts decided trades (wins + losses); break-even sells are counted
 * separately so a $0.00 sell never drags the win rate to 0%.
 */
export type WinRate = { wins: number; losses: number; breakeven: number; closed: number; percent: number | null };

/** Share of decided closed trades (sells) that realized a gain. Break-even sells are excluded. */
export function winRate(transactions: Transaction[]): WinRate {
  const sells = transactions.filter((tx) => tx.type === "sell" && tx.realizedGain !== undefined && tx.note !== STARTER_REBALANCE_NOTE);
  let wins = 0;
  let losses = 0;
  let breakeven = 0;
  for (const tx of sells) {
    const o = tradeOutcome(tx.realizedGain);
    if (o === "win") wins += 1;
    else if (o === "loss") losses += 1;
    else breakeven += 1;
  }
  const closed = wins + losses;
  return { wins, losses, breakeven, closed, percent: closed ? (wins / closed) * 100 : null };
}

/** One-line description of a win rate, e.g. "1 of 2 decided trades · 1 break-even". */
export function winRateHint(w: WinRate): string {
  const be = w.breakeven ? `${w.breakeven} break-even` : "";
  if (!w.closed) return be ? `No wins or losses yet · ${be}` : "No closed trades yet";
  return `${w.wins} of ${w.closed} closed trade${w.closed === 1 ? "" : "s"}${be ? ` · ${be}` : ""}`;
}

/** Outperformance within ±0.05 pts reads as even with the market. */
export const EVEN_THRESHOLD_PTS = 0.05;

export type MarketStanding = "ahead" | "even" | "behind";

export function marketStanding(outperformancePct: number): MarketStanding {
  if (Math.abs(outperformancePct) < EVEN_THRESHOLD_PTS) return "even";
  return outperformancePct > 0 ? "ahead" : "behind";
}

/**
 * One sentence comparing a period's return with the S&P 500, using the same ±0.05-pt
 * "even" rule as the Portfolio: e.g. "Even with the S&P 500 this week.",
 * "Ahead of the S&P 500 by 1.20 points this week."
 */
export function marketGapSentence(outperformancePct: number, period = "this week"): string {
  const s = marketStanding(outperformancePct);
  const tail = period ? ` ${period}` : "";
  if (s === "even") return `Even with the S&P 500${tail}.`;
  const pts = Math.abs(outperformancePct).toFixed(2);
  return `${s === "ahead" ? "Ahead of" : "Behind"} the S&P 500 by ${pts} points${tail}.`;
}

export function marketStandingLabel(outperformancePct: number): string {
  const s = marketStanding(outperformancePct);
  return s === "even" ? "Even with the market" : s === "ahead" ? "Ahead of the market" : "Behind the market";
}

export type BenchmarkStats = {
  points: BenchmarkPoint[];
  since: string | null;
  totalReturnPct: number;
  spyReturnPct: number;
  outperformancePct: number;
  maxDrawdownPct: number;
  winRate: WinRate;
};

export function benchmarkStats(
  snapshots: PerfSnapshot[],
  transactions: Transaction[],
  live?: PerfSnapshot | null,
): BenchmarkStats {
  const points = benchmarkSeries(snapshots, live);
  const last = points[points.length - 1];
  const totalReturnPct = last ? last.portfolio - 100 : 0;
  const spyReturnPct = last ? last.spy - 100 : 0;
  return {
    points,
    since: points[0]?.t ?? null,
    totalReturnPct,
    spyReturnPct,
    outperformancePct: totalReturnPct - spyReturnPct,
    maxDrawdownPct: maxDrawdownPct(points.map((p) => p.portfolio)),
    winRate: winRate(transactions),
  };
}

/** Unsaved "now" point for the chart, from the current quotes (null if SPY isn't quoted). */
export function livePoint(state: AppState, quotes: Quote[], now: number = Date.now()): PerfSnapshot | null {
  const spy = quoteMap(quotes).get(BENCHMARK_SYMBOL);
  const last = state.snapshots[state.snapshots.length - 1];
  if (!spy || !last || now <= ms(last.t)) return null;
  // Don't draw a "now" point priced on a different feed than the saved line.
  if (snapshotFeed(last) !== quotesFeed(quotes)) return null;
  // Same rule as saved points: a held symbol without a price would be drawn at cost, which looks
  // like a market move. Leave the "now" point out until every holding is priced.
  const summary = summarizePortfolio(state, quotes);
  if (summary.unpriced.length > 0) return null;
  return {
    t: new Date(now).toISOString(),
    value: round2(summary.total),
    spy: spy.price,
    flow: netFlowSince(state.transactions, last.t),
    src: snapshotFeed(last),
  };
}

// ---- "If you never sold" ghost line ------------------------------------------
//
// Approximation (documented in the README): Sentia doesn't store per-symbol price
// history, only total value + SPY per snapshot. For each sell we know the price at
// that moment (the fill) and every other buy/sell price of the same symbol, plus
// the live quote now. A symbol's price at a snapshot time is linearly interpolated
// between those observations (held flat before the first and after the last).
// The ghost value at time t is your real value plus, for each sell made by t,
// what those shares would be worth now minus the cash the sale brought in — i.e.
// "keep every share you ever bought, at its buy quantity". Deposits/withdrawals
// are removed exactly like the main line.

export type PriceObs = { t: number; price: number };

/** Known prices per symbol: every buy/sell fill, plus the current quote. */
export function priceObservations(transactions: Transaction[], quotes: Quote[], now: number): Map<string, PriceObs[]> {
  const map = new Map<string, PriceObs[]>();
  const add = (sym: string, obs: PriceObs) => {
    const list = map.get(sym) ?? [];
    list.push(obs);
    map.set(sym, list);
  };
  for (const tx of transactions) {
    if ((tx.type === "buy" || tx.type === "sell") && tx.symbol && tx.price && tx.price > 0) {
      add(normalizeSymbol(tx.symbol), { t: ms(tx.createdAt), price: tx.price });
    }
  }
  for (const q of quotes) if (q.price > 0) add(normalizeSymbol(q.symbol), { t: now, price: q.price });
  for (const list of map.values()) list.sort((a, b) => a.t - b.t);
  return map;
}

/** Linear interpolation between observations; flat outside the observed range (binary search). */
export function estimatePrice(obs: PriceObs[] | undefined, t: number): number | null {
  const first = obs?.[0];
  const last = obs?.[obs.length - 1];
  if (!obs || !first || !last) return null;
  if (t <= first.t) return first.price;
  if (t >= last.t) return last.price;
  // First observation at or after t.
  let lo = 1;
  let hi = obs.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((obs[mid]?.t ?? Infinity) >= t) hi = mid;
    else lo = mid + 1;
  }
  const a = obs[lo - 1];
  const b = obs[lo];
  if (!a || !b) return last.price; // unreachable: 1 <= lo <= obs.length - 1
  const span = b.t - a.t;
  return span > 0 ? a.price + ((b.price - a.price) * (t - a.t)) / span : b.price;
}

/**
 * Ghost index aligned to benchmarkSeries(snapshots, live): one value per point,
 * 100 at the first point. Returns null when there are no sells (the ghost would
 * equal your line).
 *
 * One pass over the points in time order (F26): sells are added to running per-symbol totals as
 * their time is reached, so each point costs one price lookup per sold symbol instead of a scan of
 * every sell and every observation.
 */
export function neverSoldIndex(
  snapshots: PerfSnapshot[],
  transactions: Transaction[],
  quotes: Quote[],
  live: PerfSnapshot | null | undefined,
  now: number,
): number[] | null {
  const sells = transactions
    .filter((tx) => tx.type === "sell" && tx.symbol && tx.shares && tx.price !== undefined)
    .map((tx) => ({ t: ms(tx.createdAt), sym: normalizeSymbol(tx.symbol as string), shares: tx.shares as number, price: tx.price as number, amount: tx.amount }))
    .sort((a, b) => a.t - b.t);
  const all = live ? [...snapshots, live] : snapshots;
  if (sells.length === 0 || all.length === 0) return null;
  const obs = priceObservations(transactions, quotes, now);
  const order = all.map((snap, i) => ({ i, t: ms(snap.t), value: snap.value })).sort((a, b) => a.t - b.t);
  const sold = new Map<string, { shares: number; fallback: number }>();
  let amount = 0;
  let next = 0;
  const values: number[] = new Array(all.length);
  for (const { i, t, value } of order) {
    for (let s = sells[next]; s && s.t <= t; s = sells[next]) {
      next += 1;
      const cur = sold.get(s.sym);
      sold.set(s.sym, { shares: (cur?.shares ?? 0) + s.shares, fallback: s.price });
      amount += s.amount;
    }
    let extra = -amount;
    for (const [sym, agg] of sold) extra += agg.shares * (estimatePrice(obs.get(sym), t) ?? agg.fallback);
    values[i] = value + extra;
  }
  const out = [100];
  let index = 100;
  for (let i = 1; i < all.length; i += 1) {
    // values has one entry per point (filled above), so both reads are in range.
    const prev = values[i - 1] ?? 0;
    const growth = prev > 0 ? ((values[i] ?? 0) - (all[i]?.flow ?? 0)) / prev : 1;
    if (Number.isFinite(growth) && growth > 0) index *= growth;
    out.push(index);
  }
  return out;
}

/** benchmarkSeries with the ghost line merged in (when there were sells). */
export function seriesWithGhost(
  snapshots: PerfSnapshot[],
  transactions: Transaction[],
  quotes: Quote[],
  live: PerfSnapshot | null | undefined,
  now: number,
): BenchmarkPoint[] {
  const points = benchmarkSeries(snapshots, live);
  const ghost = neverSoldIndex(snapshots, transactions, quotes, live, now);
  if (!ghost) return points;
  return points.map((p, i) => ({ ...p, ghost: ghost[i] }));
}

/** Time-weighted return over the trailing window (for league summaries). Null without two snapshots in range. */
export function trailingReturnPct(allSnapshots: PerfSnapshot[], now: number, days = 30): number | null {
  const snapshots = feedSegment(allSnapshots);
  const since = now - days * 86_400_000;
  // Start from the last snapshot at/before the window start, if any, so the full window is covered.
  let startIdx = snapshots.findIndex((s) => ms(s.t) >= since);
  if (startIdx < 0) return null;
  if (startIdx > 0) startIdx -= 1;
  const window = snapshots.slice(startIdx).filter((s) => ms(s.t) <= now);
  if (window.length < 2) return null;
  const last = benchmarkSeries(window).at(-1);
  return last ? last.portfolio - 100 : null;
}
