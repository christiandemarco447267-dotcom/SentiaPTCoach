// Settings → Past runs → Compare (Dec 25, 2026): the current run next to each kept past run, side by side.
// Pure; unit-tested in ui-dec25-final.test.ts. Past runs keep their last 500 activity entries (plus reviewed
// sells that rolled off), so win rate and best/worst trade come from those and say so when the run had more.
import { winRate } from "./benchmark";
import { archiveRun, runNumber } from "./past-runs";
import { isStarterTx } from "./storage";
import type { AppState, PastRun, Transaction } from "./types";

export type RunTradeRef = { symbol: string; gain: number; at: string };

export type RunColumn = {
  key: string;
  /** "Run 3" — numbered oldest first, like the Past runs list. */
  label: string;
  current: boolean;
  startingSize: number | null;
  /** The current run: today's account value; a past run: its value when it ended (null = not recorded). */
  endValue: number | null;
  returnPct: number | null;
  trades: number;
  /** Win rate on closed trades (sells with a gain or loss), null when none closed. */
  winRatePct: number | null;
  closed: number;
  wins: number;
  best: RunTradeRef | null;
  worst: RunTradeRef | null;
  startedAt: string;
  /** null = still running. */
  endedAt: string | null;
  /** Win rate / best / worst are from the trades kept with the run, not all of them. */
  partial: boolean;
};

function closedSells(transactions: Transaction[], journal: Transaction[]): Transaction[] {
  const seen = new Set<string>();
  const out: Transaction[] = [];
  for (const tx of [...journal, ...transactions]) {
    if (seen.has(tx.id)) continue;
    seen.add(tx.id);
    if (tx.type === "sell" && tx.realizedGain !== undefined && !isStarterTx(tx)) out.push(tx);
  }
  return out;
}

function extremes(sells: Transaction[]): { best: RunTradeRef | null; worst: RunTradeRef | null } {
  let best: Transaction | null = null;
  let worst: Transaction | null = null;
  for (const tx of sells) {
    const g = tx.realizedGain ?? 0;
    if (g > 0 && (!best || g > (best.realizedGain ?? 0))) best = tx;
    if (g < 0 && (!worst || g < (worst.realizedGain ?? 0))) worst = tx;
  }
  const ref = (t: Transaction | null): RunTradeRef | null => (t ? { symbol: t.symbol ?? "—", gain: t.realizedGain ?? 0, at: t.createdAt } : null);
  return { best: ref(best), worst: ref(worst) };
}

function column(run: PastRun, key: string, label: string, current: boolean, partialBase: boolean): RunColumn {
  const sells = closedSells(run.transactions, run.journal);
  const w = winRate(sells);
  const keptTrades = new Set([...run.journal, ...run.transactions].filter((t) => (t.type === "buy" || t.type === "sell") && !isStarterTx(t)).map((t) => t.id)).size;
  return {
    key,
    label,
    current,
    startingSize: run.startingSize,
    endValue: run.endValue,
    returnPct: run.returnPct,
    trades: run.trades,
    winRatePct: w.percent,
    closed: w.closed,
    wins: w.wins,
    ...extremes(sells),
    startedAt: run.startedAt,
    endedAt: current ? null : run.endedAt,
    partial: partialBase || keptTrades < run.trades,
  };
}

/**
 * Columns for the comparison: the current run first, then the past runs newest first.
 * `currentValue` is today's account value (cash + positions at current prices) when known.
 */
export function compareRuns(state: AppState, currentValue: number | null, now?: string): RunColumn[] {
  const live = archiveRun(state, currentValue, now);
  // The current run's own activity can also have rolled off (history.trimmed); archiveRun keeps the last 500.
  const cur = column(live, "current", `Run ${runNumber(state)}`, true, state.history.trimmed > 0);
  const past = state.pastRuns.map((run, i) => column(run, run.id, `Run ${runNumber(state, i)}`, false, false)).reverse();
  return [cur, ...past];
}
