// Live Discipline Score preview (Dec 29, 2026): "Discipline Score: 60 → 58" on the Trade form and
// in basket Review. Pure and cheap: it applies the typed trade(s) to a copy of the portfolio summary
// at the prices shown and runs the same disciplineScore() the dashboard and leagues use.
import { disciplineScore, DISCIPLINE_RULES, type DisciplineKey, type DisciplineScore, type StockRow } from "./discipline";
import { formatPercent } from "./format";
import type { HoldingValue, PortfolioSummary } from "./portfolio";
import type { AppState, PendingOrder, PriceAlert, Transaction } from "./types";
import { normalizeSymbol } from "./validation";

export type HypoTrade = {
  side: "buy" | "sell";
  symbol: string;
  shares: number;
  /** Price the trade would fill at (for a stop sell: its stop price). */
  price: number;
  /** market fills now; a stop sell adds protection; limit orders and stop buys change nothing until they fill. */
  kind?: "market" | "limit" | "stop";
  /** The buy will carry a written plan (pre-trade checklist answered): not a FOMO / revenge flag. */
  planned?: boolean;
  dayChange?: number;
};

export type DisciplinePreview = {
  before: number;
  after: number;
  delta: number;
  /** Main reason in plain words, e.g. "new holding without a thesis or stop". Null when nothing moves. */
  reason: string | null;
  /** How to keep the current score, e.g. "Write a thesis for NVDA and set an alert or stop to keep 60." */
  keepHint: string | null;
  /** Ticker the hint is about (for a fix link). */
  fixSymbol: string | null;
  /** Which tools the hint asks for. */
  fix: { thesis: boolean; guard: boolean } | null;
  result: DisciplineScore;
};

const PREVIEW_ID = (i: number) => `00000000-0000-4000-8000-${String(900000000000 + i)}`;
const PLAN = { why: "planned", exit: "planned", risk: 0 };

/** Applies trades to copies of state + summary (sells first, like the basket). Unknown sells are clamped to what's held. */
export function applyHypothetical(
  state: AppState,
  summary: PortfolioSummary,
  trades: HypoTrade[],
  now: number,
  extra?: { thesisFor?: Set<string>; guardFor?: Set<string> },
): { state: AppState; summary: PortfolioSummary } {
  const holdings: HoldingValue[] = summary.holdings.map((h) => ({ ...h }));
  let cash = summary.cash;
  const txs: Transaction[] = [];
  const orders: PendingOrder[] = [];
  const iso = new Date(now).toISOString();
  const ordered = [...trades].sort((a, b) => (a.side === b.side ? 0 : a.side === "sell" ? -1 : 1));
  ordered.forEach((t, i) => {
    const sym = normalizeSymbol(t.symbol);
    if (!sym || !(t.shares > 0) || !(t.price > 0) || !Number.isFinite(t.shares) || !Number.isFinite(t.price)) return;
    const kind = t.kind ?? "market";
    if (kind !== "market") {
      if (kind === "stop" && t.side === "sell") {
        orders.push({ id: PREVIEW_ID(i), symbol: sym, side: "sell", type: "stop", shares: t.shares, triggerPrice: t.price, status: "open", createdAt: iso, updatedAt: iso });
      }
      return;
    }
    const at = holdings.findIndex((h) => normalizeSymbol(h.symbol) === sym);
    const h = at >= 0 ? holdings[at] : undefined;
    if (t.side === "buy") {
      cash -= t.shares * t.price;
      if (h) {
        const shares = h.shares + t.shares;
        const costBasis = h.costBasis + t.shares * t.price;
        // Existing holdings stay valued at their live price; the new shares are worth the same per share.
        holdings[at] = { ...h, shares, costBasis, avgCost: costBasis / shares, marketValue: shares * h.price };
      } else {
        // A new position picks up the latest thesis already written for its symbol (same as buy()).
        const thesis = [...state.theses].reverse().find((x) => normalizeSymbol(x.symbol) === sym);
        holdings.push({
          id: PREVIEW_ID(i),
          symbol: sym,
          name: sym,
          shares: t.shares,
          avgCost: t.price,
          price: t.price,
          hasQuote: true,
          marketValue: t.shares * t.price,
          costBasis: t.shares * t.price,
          gain: 0,
          gainPercent: 0,
          dayChange: 0,
          dayChangePercent: 0,
          ...(thesis ? { thesisId: thesis.id } : {}),
        });
      }
      txs.push({
        id: PREVIEW_ID(i),
        type: "buy",
        symbol: sym,
        shares: t.shares,
        price: t.price,
        amount: t.shares * t.price,
        cashAfter: 0,
        note: "",
        createdAt: iso,
        ...(t.planned ? { plan: PLAN } : {}),
        ...(t.dayChange !== undefined && Number.isFinite(t.dayChange) ? { dayChange: t.dayChange } : {}),
      });
    } else {
      if (!h) return;
      const qty = Math.min(t.shares, h.shares);
      cash += qty * t.price;
      const shares = h.shares - qty;
      if (shares <= 1e-9) holdings.splice(at, 1);
      else holdings[at] = { ...h, shares, costBasis: h.avgCost * shares, marketValue: shares * h.price };
      txs.push({
        id: PREVIEW_ID(i),
        type: "sell",
        symbol: sym,
        shares: qty,
        price: t.price,
        amount: qty * t.price,
        realizedGain: (t.price - h.avgCost) * qty,
        cashAfter: 0,
        note: "",
        createdAt: iso,
        ...(t.dayChange !== undefined && Number.isFinite(t.dayChange) ? { dayChange: t.dayChange } : {}),
      });
    }
  });
  const alerts: PriceAlert[] = [];
  if (extra?.thesisFor?.size) {
    for (const [i, h] of holdings.entries()) if (extra.thesisFor.has(normalizeSymbol(h.symbol)) && !h.thesisId) holdings[i] = { ...h, thesisId: PREVIEW_ID(500 + i) };
  }
  if (extra?.guardFor?.size) {
    let k = 0;
    for (const sym of extra.guardFor) {
      alerts.push({ id: PREVIEW_ID(700 + k), symbol: sym, direction: "below", price: 1, status: "active", createdAt: iso });
      k += 1;
    }
  }
  const investments = holdings.reduce((s, h) => s + h.marketValue, 0);
  const nextSummary: PortfolioSummary = { ...summary, cash, holdings, investments, total: cash + investments };
  const nextState: AppState = {
    ...state,
    transactions: txs.length ? [...state.transactions, ...txs] : state.transactions,
    orders: orders.length ? [...state.orders, ...orders] : state.orders,
    alerts: alerts.length ? [...state.alerts, ...alerts] : state.alerts,
  };
  return { state: nextState, summary: nextSummary };
}

const pts = (r: DisciplineScore, k: DisciplineKey) => r.parts.find((p) => p.key === k)?.points ?? 0;

function reasonFor(before: DisciplineScore, after: DisciplineScore, trades: HypoTrade[]): string | null {
  const keys: DisciplineKey[] = ["thesis", "sizing", "diversification", "biases", "riskTools"];
  const moves = keys.map((k) => ({ k, d: pts(after, k) - pts(before, k) })).filter((m) => Math.abs(m.d) >= 0.05);
  if (!moves.length) return null;
  const down = after.score < before.score || (after.score === before.score && moves.some((m) => m.d < 0));
  const sorted = moves.sort((a, b) => (down ? a.d - b.d : b.d - a.d));
  const top = sorted[0];
  if (!top) return null;
  const buys = trades.filter((t) => t.side === "buy" && (t.kind ?? "market") === "market");
  const beforeSyms = new Set(before.rows.map((r) => normalizeSymbol(r.symbol)));
  const newSyms = buys.map((t) => normalizeSymbol(t.symbol)).filter((s) => !beforeSyms.has(s));
  const rowOf = (sym: string) => after.rows.find((r) => normalizeSymbol(r.symbol) === sym);
  const cap = DISCIPLINE_RULES.maxPositionPct;
  const tradedSyms = trades.map((t) => normalizeSymbol(t.symbol));
  switch (top.k) {
    case "thesis":
    case "riskTools": {
      if (top.d < 0) {
        const bare = tradedSyms.map(rowOf).find((r) => r && (!r.thesis || !r.guarded));
        const both = bare && !bare.thesis && !bare.guarded;
        const what = both ? "a thesis or stop" : bare && !bare.thesis ? "a thesis" : "an alert or stop";
        if (bare && newSyms.includes(normalizeSymbol(bare.symbol))) return `new holding without ${what}`;
        if (bare) return `more of your money in ${bare.symbol}, which has no ${what.replace(/^an? /, "")}`;
        return top.k === "thesis" ? "less of your invested $ has a thesis" : "less of your invested $ has an alert or stop";
      }
      return top.k === "thesis" ? "more of your invested $ backed by a thesis" : "more of your invested $ protected by an alert or stop";
    }
    case "sizing": {
      const big = tradedSyms.map(rowOf).find((r) => r && !r.sizeOk);
      if (top.d < 0 && big) return `${big.symbol} would be ${formatPercent(big.weightPct, false, 0)} of your portfolio (guide: ${cap}%)`;
      return top.d > 0 ? `positions closer to the ${cap}% sizing guide` : `a position over the ${cap}% sizing guide`;
    }
    case "diversification":
      return top.d > 0 ? (newSyms.length ? "adds a new holding to your mix" : "spreads your money more evenly") : "concentrates your money in fewer holdings";
    case "biases":
      return top.d < 0 ? "this trade would count as a bias flag (see the nudge above)" : "fewer bias flags in the last 30 days";
  }
  return null;
}

/** Score now vs. after the given trades, with the main reason and how to keep the current score. */
export function previewDiscipline(state: AppState, summary: PortfolioSummary, trades: HypoTrade[], now: number = Date.now()): DisciplinePreview | null {
  const valid = trades.filter((t) => t.symbol && t.shares > 0 && t.price > 0 && Number.isFinite(t.shares) && Number.isFinite(t.price));
  if (!valid.length) return null;
  const before = disciplineScore(state, summary, now);
  const hypo = applyHypothetical(state, summary, valid, now);
  const after = disciplineScore(hypo.state, hypo.summary, now);
  const delta = after.score - before.score;
  const reason = reasonFor(before, after, valid);

  let keepHint: string | null = null;
  let fixSymbol: string | null = null;
  let fix: DisciplinePreview["fix"] = null;
  if (delta < 0) {
    // Which buys end up uncovered, and would a thesis and/or a guard keep the score?
    const buySyms = [...new Set(valid.filter((t) => t.side === "buy" && (t.kind ?? "market") === "market").map((t) => normalizeSymbol(t.symbol)))];
    const bare = buySyms
      .map((s) => after.rows.find((r) => normalizeSymbol(r.symbol) === s))
      .filter((r): r is StockRow => Boolean(r) && (!r?.thesis || !r?.guarded));
    const first = bare[0];
    if (first) {
      const needThesis = new Set(bare.filter((r) => !r.thesis).map((r) => normalizeSymbol(r.symbol)));
      const needGuard = new Set(bare.filter((r) => !r.guarded).map((r) => normalizeSymbol(r.symbol)));
      const tryWith = (t: Set<string>, g: Set<string>) => {
        const h = applyHypothetical(state, summary, valid, now, { thesisFor: t, guardFor: g });
        return disciplineScore(h.state, h.summary, now).score;
      };
      const empty = new Set<string>();
      const sym = normalizeSymbol(first.symbol);
      const names = (s: Set<string>) => [...s].join(", ");
      if (needThesis.size && tryWith(needThesis, empty) >= before.score) {
        keepHint = `Write a thesis for ${names(needThesis)} to keep ${before.score}.`;
        fix = { thesis: true, guard: false };
      } else if (needGuard.size && tryWith(empty, needGuard) >= before.score) {
        keepHint = `Set a price alert or stop on ${names(needGuard)} to keep ${before.score}.`;
        fix = { thesis: false, guard: true };
      } else if (tryWith(needThesis, needGuard) >= before.score) {
        keepHint = `Write a thesis${needGuard.size ? " and set an alert or stop" : ""} for ${names(new Set([...needThesis, ...needGuard]))} to keep ${before.score}.`;
        fix = { thesis: needThesis.size > 0, guard: needGuard.size > 0 };
      } else {
        const gain = tryWith(needThesis, needGuard) - after.score;
        if (gain > 0) {
          keepHint = `A thesis${needGuard.size ? " and an alert or stop" : ""} for ${names(new Set([...needThesis, ...needGuard]))} would win back ${gain} point${gain === 1 ? "" : "s"}.`;
          fix = { thesis: needThesis.size > 0, guard: needGuard.size > 0 };
        }
      }
      if (fix) fixSymbol = sym;
    }
    if (!keepHint) {
      // Sizing: the most shares of a single buy that stay at or under the guide.
      const oversized = valid.find((t) => t.side === "buy" && (t.kind ?? "market") === "market" && after.rows.some((r) => normalizeSymbol(r.symbol) === normalizeSymbol(t.symbol) && !r.sizeOk));
      if (oversized) {
        const sym = normalizeSymbol(oversized.symbol);
        const held = hypo.summary.holdings.find((h) => normalizeSymbol(h.symbol) === sym);
        const pricePer = held?.price ?? oversized.price;
        const otherMv = (held?.marketValue ?? 0) - oversized.shares * pricePer;
        const totalAfter = hypo.summary.total;
        const maxMv = (DISCIPLINE_RULES.maxPositionPct / 100) * totalAfter - otherMv;
        const maxShares = pricePer > 0 ? Math.floor(maxMv / pricePer) : 0;
        if (maxShares > 0 && maxShares < oversized.shares) keepHint = `Buy ${maxShares} share${maxShares === 1 ? "" : "s"} or fewer to stay within the ${DISCIPLINE_RULES.maxPositionPct}% sizing guide.`;
        else if (maxShares <= 0) keepHint = `${sym} is already at the ${DISCIPLINE_RULES.maxPositionPct}% sizing guide; adding more lowers Position sizing.`;
      }
    }
  }
  return { before: before.score, after: after.score, delta, reason, keepHint, fixSymbol, fix, result: after };
}
