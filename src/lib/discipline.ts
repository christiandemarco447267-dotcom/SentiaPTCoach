// Discipline Score (0–100): a process score, not a performance score. Five equally
// weighted parts reward habits — documented reasons, sane sizing, diversification,
// avoiding behavioural biases and using risk tools (pure; unit-tested).
import { biasReport, type BiasReport } from "./biases";
import type { PortfolioSummary } from "./portfolio";
import { BROAD_FUND_SECTORS, sectorOf } from "./sectors";
import type { AppState } from "./types";
import { normalizeSymbol } from "./validation";
import { formatPercent } from "./format";

export const DISCIPLINE_RULES = {
  /** Positions at or below this share of the total portfolio (cash included) get full sizing credit (20% since Dec 29, 2026; was 25%). */
  maxPositionPct: 20,
  /** …and no sizing credit at or above this share. */
  zeroCreditPositionPct: 40,
  /** Holdings for full "number of positions" credit. */
  targetHoldings: 5,
  /** Diversification units for full sector credit (a broad fund counts as 2). */
  targetSectorUnits: 4,
} as const;

export const DISCIPLINE_MILESTONES = [60, 75, 90] as const;

export type DisciplineKey = "thesis" | "sizing" | "diversification" | "biases" | "riskTools";

export type DisciplinePart = {
  key: DisciplineKey;
  label: string;
  points: number;
  max: number;
  detail: string;
  tip: string;
};

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const r1 = (v: number) => Math.round(v * 10) / 10;

/** The one name for this score, everywhere (dashboard, Insights, coach, report card). */
export const DISCIPLINE_NAME = "Discipline Score";

/** The one set of bands for the Discipline Score (highest first). */
export const DISCIPLINE_BANDS = [
  { min: 85, label: "Excellent", color: "#34d399" },
  { min: 70, label: "Strong", color: "#a78bfa" },
  { min: 50, label: "Building", color: "#fbbf24" },
  { min: 0, label: "Needs work", color: "#fb7185" },
] as const;

function bandFor(score: number) {
  // Fallback (score below 0 or NaN): the lowest band, "Needs work" (min 0).
  return DISCIPLINE_BANDS.find((b) => score >= b.min) ?? DISCIPLINE_BANDS[3];
}

export function gradeFor(score: number): string {
  return bandFor(score).label;
}

export function disciplineColor(score: number): string {
  return bandFor(score).color;
}

/** "Discipline Score 71/100 (Strong)" — the same wording on every surface. */
export function disciplineLabel(d: Pick<DisciplineScore, "score" | "grade">): string {
  return `${DISCIPLINE_NAME} ${d.score}/100 (${d.grade})`;
}

/** "85+ Excellent, 70–84 Strong, 50–69 Building, under 50 Needs work". */
export function disciplineBandsText(): string {
  return DISCIPLINE_BANDS.map((b, i) => {
    const above = DISCIPLINE_BANDS[i - 1]; // undefined only for the first (top) band
    return !above ? `${b.min}+ ${b.label}` : b.min === 0 ? `under ${above.min} ${b.label}` : `${b.min}–${above.min - 1} ${b.label}`;
  }).join(", ");
}

/** Minimal record of a score, to explain what moved it after a trade. */
export type DisciplineSnapshot = { score: number; parts: Partial<Record<DisciplineKey, number>> };

export function disciplineSnapshot(d: DisciplineScore): DisciplineSnapshot {
  const parts: Partial<Record<DisciplineKey, number>> = {};
  for (const p of d.parts) parts[p.key] = p.points;
  return { score: d.score, parts };
}

/**
 * Short "why it changed" line between two snapshots, e.g.
 * "Up 6 since your last trade: Thesis coverage +5, Diversification +1." Null when unchanged.
 */
export function disciplineChangeWhy(prev: DisciplineSnapshot, next: DisciplineScore): string | null {
  const delta = next.score - prev.score;
  if (delta === 0) return null;
  const moves = next.parts
    .map((p) => ({ label: p.label, d: Math.round((p.points - (prev.parts[p.key] ?? p.points)) * 10) / 10 }))
    .filter((m) => Math.abs(m.d) >= 0.5)
    .sort((a, b) => Math.abs(b.d) - Math.abs(a.d))
    .slice(0, 3)
    .map((m) => `${m.label} ${m.d > 0 ? "+" : "−"}${Math.round(Math.abs(m.d))}`);
  return `${delta > 0 ? "Up" : "Down"} ${Math.abs(delta)} since your last trade${moves.length ? `: ${moves.join(", ")}` : ""}.`;
}

/** Highest milestone at or below the score (0 when none reached). */
export function milestoneFor(score: number): number {
  let reached = 0;
  for (const m of DISCIPLINE_MILESTONES) if (score >= m) reached = m;
  return reached;
}

/** Symbols that have a protective tool: an active price alert, an open sell stop, or a stress-test exit price. */
export function protectedSymbols(state: AppState): Set<string> {
  const out = new Set<string>();
  for (const a of state.alerts) if (a.status === "active") out.add(normalizeSymbol(a.symbol));
  for (const o of state.orders) if (o.status === "open" && o.side === "sell" && o.type === "stop") out.add(normalizeSymbol(o.symbol));
  for (const t of state.theses) if (t.stressTest?.exitPrice) out.add(normalizeSymbol(t.symbol));
  return out;
}

/** One holding's share of the score (Dec 29, 2026: the "By stock" breakdown). */
export type StockRow = {
  symbol: string;
  /** Share of the total portfolio including cash, at live prices (what Position sizing uses). */
  weightPct: number;
  /** Share of the invested market value (what Thesis coverage and Alerts & stops use). */
  investedPct: number;
  marketValue: number;
  hasQuote: boolean;
  thesis: boolean;
  guarded: boolean;
  sizeOk: boolean;
  /** Bias flags in the last 30 days on this ticker. */
  biasFlags: number;
  /** Points lost on this holding, per part, rounded to 0.1 so each part reconciles exactly. */
  lost: { thesis: number; riskTools: number; sizing: number; biases: number };
  lostTotal: number;
};

/** Points lost that belong to no single holding: Diversification (the mix as a whole) and bias flags on tickers you no longer hold. */
export type AccountLoss = { diversification: number; biases: number };

export type DisciplineScore = {
  score: number;
  grade: string;
  parts: DisciplinePart[];
  bias: BiasReport;
  /** Holdings sorted by points lost (most first). */
  rows: StockRow[];
  account: AccountLoss;
  /** Share of invested $ with a thesis / with an alert, stop or stress-test exit (0–100). */
  coverage: { thesisPct: number; riskPct: number };
};

/**
 * Splits `total` (a multiple of 0.1) over raw shares so the rounded pieces add up to it exactly
 * (largest remainder at 0.1 precision).
 */
export function apportion(raw: number[], total: number): number[] {
  const units = Math.round(total * 10);
  const sum = raw.reduce((s, v) => s + Math.max(0, v), 0);
  if (units <= 0 || sum <= 0) return raw.map(() => 0);
  const scaled = raw.map((v) => (Math.max(0, v) / sum) * units);
  const floors = scaled.map(Math.floor);
  let left = units - floors.reduce((s, v) => s + v, 0);
  const order = scaled.map((v, i) => ({ i, r: v - Math.floor(v) })).sort((a, b) => b.r - a.r || a.i - b.i);
  for (const o of order) {
    if (left <= 0) break;
    floors[o.i] = (floors[o.i] ?? 0) + 1;
    left -= 1;
  }
  return floors.map((u) => u / 10);
}

/** Effective count of a set of weights (1 / Σw²): n equal weights → n; one dominant weight → near 1. */
function effectiveCount(weights: number[]): number {
  const sum = weights.reduce((s, w) => s + w, 0);
  if (sum <= 0) return 0;
  const hhi = weights.reduce((s, w) => s + (w / sum) ** 2, 0);
  return hhi > 0 ? 1 / hhi : 0;
}

const pctText = (v: number) => formatPercent(v, false, 0);

/**
 * The Discipline Score. Since Dec 29, 2026 every weight uses live market value: Thesis coverage
 * and Alerts & stops are the share of invested dollars covered, Position sizing is each holding's
 * share of the whole portfolio (cash included), Diversification is the value-weighted spread. So a
 * spike or a dip that changes exposure moves the score; gains and losses themselves never do.
 * Holdings without a price are valued at cost (the same rule as the portfolio screens).
 */
export function disciplineScore(state: AppState, summary: PortfolioSummary, now: number = Date.now()): DisciplineScore {
  const holdings = summary.holdings.filter((h) => h.shares > 0);
  const n = holdings.length;
  const parts: DisciplinePart[] = [];
  const invested = holdings.reduce((s, h) => s + Math.max(0, h.marketValue), 0);
  // Share of invested $ (equal shares when nothing has a value, e.g. every price is 0).
  const v = holdings.map((h) => (invested > 0 ? Math.max(0, h.marketValue) / invested : n ? 1 / n : 0));
  const guarded = protectedSymbols(state);
  const hasThesis = holdings.map((h) => Boolean(h.thesisId));
  const isGuarded = holdings.map((h) => guarded.has(normalizeSymbol(h.symbol)));
  const count = (flags: boolean[]) => flags.filter(Boolean).length;
  const holdingsWord = (k: number) => `${k} of ${n} holding${n === 1 ? "" : "s"}`;

  // 1. Thesis coverage (share of invested $)
  const thesisRaw = n ? v.reduce((s, w, i) => s + (hasThesis[i] ? w : 0), 0) : 1;
  const thesisPts = r1(20 * thesisRaw);
  parts.push({
    key: "thesis",
    label: "Thesis coverage",
    points: thesisPts,
    max: 20,
    detail: n ? `Theses cover ${pctText(thesisRaw * 100)} of your invested $ (${holdingsWord(count(hasThesis))}).` : "No holdings yet, so nothing is undocumented.",
    tip: "Link every position to a thesis so you know why you own it. Bigger positions count for more.",
  });

  // 2. Position sizing: each position over the guide costs points (all of them, not just the largest).
  const total = Math.max(summary.total, 1e-9);
  const weightPct = holdings.map((h) => (Math.max(0, h.marketValue) / total) * 100);
  const { maxPositionPct: cap, zeroCreditPositionPct: zero } = DISCIPLINE_RULES;
  const pen = weightPct.map((pct) => (pct <= cap ? 0 : clamp01((pct - cap) / (zero - cap))));
  const penSum = pen.reduce((s, p) => s + p, 0);
  const sizingRatio = 1 - Math.min(1, penSum);
  const sizingPts = r1(20 * sizingRatio);
  const largestIdx = weightPct.reduce((m, pct, i) => (pct > (weightPct[m] ?? -1) ? i : m), 0);
  const largest = { symbol: holdings[largestIdx]?.symbol ?? "", pct: weightPct[largestIdx] ?? 0 };
  const oversized = weightPct.filter((pct) => pct > cap).length;
  parts.push({
    key: "sizing",
    label: "Position sizing",
    points: sizingPts,
    max: 20,
    detail: n
      ? `Largest position: ${largest.symbol} at ${formatPercent(largest.pct, false, largest.pct > cap && largest.pct < cap + 1 ? 1 : 0)} of your total portfolio (including cash)${oversized ? `. ${oversized === 1 ? "1 position is" : `${oversized} positions are`} over ${cap}% of your portfolio` : ""}.`
      : "No positions to size yet.",
    tip: `Keep any single position at or below about ${cap}% of your total portfolio (including cash). A big rally can push a position over, too.`,
  });

  // 3. Diversification, by value: effective holdings and effective sectors (a broad fund counts as 2).
  const sectorW = new Map<string, number>();
  holdings.forEach((h, i) => {
    const s = sectorOf(h.symbol);
    sectorW.set(s, (sectorW.get(s) ?? 0) + (v[i] ?? 0));
  });
  const unitWeights: number[] = [];
  for (const [s, w] of sectorW) {
    if (BROAD_FUND_SECTORS.includes(s as (typeof BROAD_FUND_SECTORS)[number])) unitWeights.push(w / 2, w / 2);
    else unitWeights.push(w);
  }
  const effHoldings = effectiveCount(v);
  const effUnits = effectiveCount(unitWeights);
  const divRatio = n
    ? 0.5 * clamp01(effHoldings / DISCIPLINE_RULES.targetHoldings) + 0.5 * clamp01(effUnits / DISCIPLINE_RULES.targetSectorUnits)
    : 0;
  const divPts = r1(20 * divRatio);
  const sectorsN = sectorW.size;
  const even = Math.abs(effHoldings - n) < 0.05;
  parts.push({
    key: "diversification",
    label: "Diversification",
    points: divPts,
    max: 20,
    detail: n
      ? `${n} holding${n === 1 ? "" : "s"} across ${sectorsN} sector${sectorsN === 1 ? "" : "s"} or fund type${sectorsN === 1 ? "" : "s"}.${even || n === 1 ? "" : ` By value, that spreads like ${effHoldings.toFixed(1)} equal-sized holdings.`}`
      : "All cash — no diversification yet.",
    tip: "Spread your money across several holdings and sectors; broad index funds count extra. One giant position counts as little spread.",
  });

  // 4. Biases avoided (last 30 days)
  const bias = biasReport(state.transactions, now, 30);
  const biasRatio = bias.trades ? clamp01(1 - bias.total / bias.trades) : 1;
  const biasPts = r1(20 * biasRatio);
  parts.push({
    key: "biases",
    label: "Biases avoided",
    points: biasPts,
    max: 20,
    detail: bias.trades
      ? `${bias.total} bias flag${bias.total === 1 ? "" : "s"} across ${bias.trades} trade${bias.trades === 1 ? "" : "s"} in the last 30 days.`
      : "No trades in the last 30 days.",
    tip: "Slow down after losses and big moves; trade the plan, not the feeling.",
  });

  // 5. Alerts & stops (share of invested $ with an alert, stop order or stress-test exit)
  const riskRaw = n ? v.reduce((s, w, i) => s + (isGuarded[i] ? w : 0), 0) : 1;
  const riskPts = r1(20 * riskRaw);
  parts.push({
    key: "riskTools",
    label: "Alerts & stops",
    points: riskPts,
    max: 20,
    detail: n
      ? `Alerts, stops or stress-test exits cover ${pctText(riskRaw * 100)} of your invested $ (${holdingsWord(count(isGuarded))}).`
      : "No positions to protect yet.",
    tip: "Set a price alert or stop for each holding, or stress-test its thesis with an exit price. Bigger positions count for more.",
  });

  // ---- Per-stock attribution (each part's rounded points reconcile exactly) ----
  const idx = new Map(holdings.map((h, i) => [normalizeSymbol(h.symbol), i]));
  const flagsBy = holdings.map(() => 0);
  let otherFlags = 0;
  const flag = (sym: string | undefined) => {
    const i = sym ? idx.get(normalizeSymbol(sym)) : undefined;
    if (i === undefined) otherFlags += 1;
    else flagsBy[i] = (flagsBy[i] ?? 0) + 1;
  };
  for (const e of bias.events) flag(e.symbol);
  if (bias.counts.disposition > 0) {
    const lingering = bias.disposition.lingeringLosers;
    if (lingering.length) for (const c of lingering) flag(c.symbol);
    else flag(undefined);
  }
  const thesisLost = apportion(v.map((w, i) => (hasThesis[i] ? 0 : w)), r1(20 - thesisPts));
  const riskLost = apportion(v.map((w, i) => (isGuarded[i] ? 0 : w)), r1(20 - riskPts));
  const sizingLost = apportion(pen, r1(20 - sizingPts));
  const biasSplit = apportion([...flagsBy, otherFlags], r1(20 - biasPts));
  const rows: StockRow[] = holdings.map((h, i) => {
    const lost = { thesis: thesisLost[i] ?? 0, riskTools: riskLost[i] ?? 0, sizing: sizingLost[i] ?? 0, biases: biasSplit[i] ?? 0 };
    return {
      symbol: h.symbol,
      weightPct: weightPct[i] ?? 0,
      investedPct: (v[i] ?? 0) * 100,
      marketValue: h.marketValue,
      hasQuote: h.hasQuote,
      thesis: Boolean(hasThesis[i]),
      guarded: Boolean(isGuarded[i]),
      sizeOk: (weightPct[i] ?? 0) <= cap,
      biasFlags: flagsBy[i] ?? 0,
      lost,
      lostTotal: r1(lost.thesis + lost.riskTools + lost.sizing + lost.biases),
    };
  });
  rows.sort((a, b) => b.lostTotal - a.lostTotal || b.weightPct - a.weightPct || a.symbol.localeCompare(b.symbol));
  const account: AccountLoss = { diversification: r1(20 - divPts), biases: biasSplit[holdings.length] ?? 0 };

  const score = Math.round(parts.reduce((s, p) => s + p.points, 0));
  return {
    score: Math.max(0, Math.min(100, score)),
    grade: gradeFor(score),
    parts,
    bias,
    rows,
    account,
    coverage: { thesisPct: thesisRaw * 100, riskPct: riskRaw * 100 },
  };
}

/** The weakest part (most points left on the table), for "what to work on next". */
export function weakestPart(result: DisciplineScore): DisciplinePart | null {
  const sorted = [...result.parts].sort((a, b) => b.max - b.points - (a.max - a.points));
  return sorted[0] && sorted[0].max - sorted[0].points > 0.5 ? sorted[0] : null;
}

export type PartReconcile = { key: DisciplineKey; label: string; max: number; stockLost: number; accountLost: number; points: number };

/**
 * How each part adds up from the By-stock rows: max − points lost on holdings − account-level
 * points lost = the part's points (exact at 0.1; the total score is their sum rounded to a whole number).
 */
export function reconcileParts(result: DisciplineScore): PartReconcile[] {
  return result.parts.map((p) => {
    const stockLost =
      p.key === "diversification" ? 0 : r1(result.rows.reduce((s, row) => s + ((row.lost as Record<string, number>)[p.key] ?? 0), 0));
    const accountLost = p.key === "diversification" ? result.account.diversification : p.key === "biases" ? result.account.biases : 0;
    return { key: p.key, label: p.label, max: p.max, stockLost, accountLost, points: p.points };
  });
}

/** Sum of the five parts before rounding to the whole-number score (e.g. 59.6 → 60). */
export function partsSum(result: Pick<DisciplineScore, "parts">): number {
  return r1(result.parts.reduce((s, p) => s + p.points, 0));
}
