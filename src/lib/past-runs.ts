// "Change account size" (Dec 25, 2026): start a new run at a new starting size while keeping the
// current one as a past run (its trades, journal, theses, performance and report cards), so a
// reset never deletes the user's history. Pure; unit-tested in account-size-dec25.test.ts.
import { DEFAULT_ACCOUNT_SIZE, isValidAccountSize, type StarterPrices } from "./account-size";
import { benchmarkStats, capSnapshots } from "./benchmark";
import { realizedPnl, round2 } from "./portfolio";
import { commit, createInitialState, isStarterTx, newId, nowIso, startingSizeOf } from "./storage";
import type { AppState, PastRun } from "./types";
import { LIMITS } from "./validation";

const clampPct = (v: number) => Math.max(-100, Math.min(100_000, round2(v)));

/** Net deposits minus withdrawals the user made after the opening deposit (the starter's own deposit excluded). */
function netFlowAfterStart(state: AppState): number {
  let flow = state.history.netFlow;
  for (const tx of state.transactions) {
    if (isStarterTx(tx) || tx.note === "Fresh start") continue;
    if (tx.type === "deposit") flow += tx.amount;
    if (tx.type === "withdraw") flow -= tx.amount;
  }
  return flow;
}

/**
 * The current run, as it will be kept. `endValue` = today's account value (cash + positions at
 * current prices) when known; otherwise positions are valued at cost. The return is time-weighted
 * from the run's performance points when there are at least two (deposits excluded), else the
 * simple return against the starting size (plus any later deposits).
 */
export function archiveRun(state: AppState, endValue: number | null, now: string = nowIso()): PastRun {
  const size = startingSizeOf(state);
  const atCost = round2(state.cash + state.holdings.reduce((sum, h) => sum + h.shares * h.avgCost, 0));
  const value = endValue !== null && Number.isFinite(endValue) && endValue >= 0 ? round2(endValue) : atCost;
  const stats = benchmarkStats(state.snapshots, state.transactions);
  let returnPct: number | null = null;
  let spyReturnPct: number | null = null;
  if (stats.points.length >= 2) {
    returnPct = clampPct(stats.totalReturnPct);
    spyReturnPct = clampPct(stats.spyReturnPct);
  } else if (size !== null) {
    const base = size + netFlowAfterStart(state);
    if (base > 0) returnPct = clampPct((value / base - 1) * 100);
  }
  // When the run began: its opening deposit, else when the previous run ended, else the account's creation.
  const opening = [...state.transactions].reverse().find((t) => t.type === "deposit" && (t.note === "Starting balance" || t.note === "Fresh start"));
  const startedAt = opening?.createdAt ?? state.pastRuns[state.pastRuns.length - 1]?.endedAt ?? state.createdAt;
  const kept = state.transactions.slice(-LIMITS.maxPastRunTransactions);
  const keptIds = new Set(kept.map((t) => t.id));
  // Journal entries (plans / reviews) whose trade is no longer in the kept activity list.
  const journal = [...state.history.journal, ...state.transactions.filter((t) => !keptIds.has(t.id) && (t.plan || t.review))]
    .filter((t) => !keptIds.has(t.id))
    .slice(-LIMITS.maxPastRunJournal);
  const trades = state.transactions.filter((t) => (t.type === "buy" || t.type === "sell") && !isStarterTx(t)).length;
  return {
    id: newId(),
    startingSize: size,
    startedAt,
    endedAt: now,
    endValue: Math.min(value, LIMITS.maxMoney * 10),
    returnPct,
    spyReturnPct,
    realized: round2(realizedPnl(state)),
    trades,
    holdings: state.holdings.map((h) => ({ symbol: h.symbol, shares: h.shares, avgCost: h.avgCost })),
    transactions: kept,
    journal,
    theses: state.theses,
    snapshots: capSnapshots(state.snapshots, LIMITS.maxPastRunSnapshots),
    reports: state.reports.slice(0, LIMITS.maxPastRunReports),
  };
}

export type ChangeSizeOptions = {
  /** Start with the sample starter funds (whole shares, scaled to the size) instead of cash only. */
  starter?: boolean;
  /** Today's account value, to record on the past run. */
  endValue?: number | null;
  /** Prices to buy the starter funds at (the device's last real quotes); fixed prices when missing. */
  prices?: StarterPrices;
};

/**
 * Archive the current run and start a new one at `size`. Kept as they are: profile and setup,
 * settings, watchlist, price alerts, badges, friend leagues, Time Machine results. The new run
 * starts with no orders (open ones end with the old run), no performance points and no report cards.
 */
export function changeAccountSize(state: AppState, size: number, options: ChangeSizeOptions = {}): AppState {
  if (!isValidAccountSize(size)) throw new Error("Choose a starting size from $1,000 to $1,000,000 in whole dollars.");
  const now = nowIso();
  const past = archiveRun(state, options.endValue ?? null, now);
  const fresh = createInitialState(size, { starter: options.starter ?? false, prices: options.prices });
  const pastRuns = [...state.pastRuns, past].slice(-LIMITS.maxPastRuns);
  return commit({
    ...fresh,
    profileName: state.profileName,
    onboardedAt: state.onboardedAt,
    profileSetupAt: state.profileSetupAt,
    profile: state.profile,
    watchlist: state.watchlist,
    alerts: state.alerts,
    settings: state.settings,
    achievements: { ...state.achievements, starterNoticeDismissed: !fresh.holdings.length || state.achievements.starterNoticeDismissed },
    replayHistory: state.replayHistory,
    leagues: state.leagues,
    badges: state.badges,
    pastRuns,
    createdAt: state.createdAt,
  });
}

/** Is this account still the untouched starting demo (no trade, deposit or setup of the user's own)? */
export function isUntouchedStart(state: AppState): boolean {
  if (state.pastRuns.length || state.orders.length || state.reports.length) return false;
  if (state.history.trimmed > 0) return false;
  return state.transactions.every((tx) => isStarterTx(tx));
}

/**
 * Sign-up: re-seed an untouched starting account at the size the user picked (no past run is kept,
 * since there is nothing of theirs to keep). An account with the user's own activity is left as is.
 */
export function chooseStartingSize(state: AppState, size: number, prices?: StarterPrices): AppState {
  if (!isValidAccountSize(size)) throw new Error("Choose a starting size from $1,000 to $1,000,000 in whole dollars.");
  if (!isUntouchedStart(state)) return state;
  if (startingSizeOf(state) === size && state.startingSize === size) return state;
  const fresh = createInitialState(size, { prices });
  return commit({
    ...fresh,
    profileName: state.profileName,
    onboardedAt: state.onboardedAt,
    profileSetupAt: state.profileSetupAt,
    profile: state.profile,
    watchlist: state.watchlist,
    alerts: state.alerts,
    settings: state.settings,
    achievements: state.achievements,
    replayHistory: state.replayHistory,
    leagues: state.leagues,
    badges: state.badges,
    createdAt: state.createdAt,
  });
}

/** "Run 2 · $25,000" style label: runs are numbered from 1, oldest first; the current one is last + 1. */
export function runNumber(state: Pick<AppState, "pastRuns">, index?: number): number {
  return (index ?? state.pastRuns.length) + 1;
}

/**
 * Settings → Reset workspace: back to the starting demo at the account's current starting size
 * (not a fixed $50K). Past runs are kept; the current run itself is cleared (the confirm says so,
 * and points to Change account size to keep it as a past run).
 */
export function resetWorkspace(state: Pick<AppState, "startingSize" | "transactions" | "pastRuns">, prices?: StarterPrices): AppState {
  const size = startingSizeOf(state);
  const fresh = createInitialState(size !== null && isValidAccountSize(size) ? size : DEFAULT_ACCOUNT_SIZE, { prices });
  return state.pastRuns.length ? commit({ ...fresh, pastRuns: state.pastRuns }) : fresh;
}
