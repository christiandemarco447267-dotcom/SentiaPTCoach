// Elite "risk & concentration deep-dive": plain, educational measures of how concentrated a
// paper portfolio is. Pure (unit-tested). Describes the portfolio; never recommends a trade.
import { DISCIPLINE_RULES } from "./discipline";
import type { PortfolioSummary } from "./portfolio";
import { BROAD_FUND_SECTORS, sectorWeights, type SectorWeight } from "./sectors";

export type RiskDeepDive = {
  /** Share of the whole account (holdings + cash), in percent. */
  cashPct: number;
  topHolding: { symbol: string; pct: number } | null;
  top3Pct: number;
  /** "Effective number of holdings" = 1 / Σw² (Herfindahl). 1 = everything in one position. */
  effectiveHoldings: number;
  holdings: number;
  topSector: SectorWeight | null;
  sectors: SectorWeight[];
  /** Positions with an unrealized loss of 15% or more. */
  deepLosers: { symbol: string; gainPct: number }[];
  /** Short, factual observations (no advice). */
  notes: string[];
  level: "low" | "moderate" | "high";
};

const round1 = (n: number) => Math.round(n * 10) / 10;

export function riskDeepDive(summary: Pick<PortfolioSummary, "cash" | "total" | "holdings">): RiskDeepDive {
  const positions = summary.holdings.filter((h) => h.marketValue > 0);
  const invested = positions.reduce((s, h) => s + h.marketValue, 0);
  const total = summary.total > 0 ? summary.total : invested + Math.max(0, summary.cash);
  const weights = positions.map((h) => ({ symbol: h.symbol, w: invested > 0 ? h.marketValue / invested : 0 })).sort((a, b) => b.w - a.w);
  const acctPct = (value: number) => (total > 0 ? (value / total) * 100 : 0);
  const sorted = [...positions].sort((a, b) => b.marketValue - a.marketValue);
  const top = sorted[0];
  const hhi = weights.reduce((s, x) => s + x.w * x.w, 0);
  const sectors = sectorWeights(positions.map((h) => ({ symbol: h.symbol, value: h.marketValue })));
  const topSector = sectors[0] ?? null;
  const deepLosers = positions.filter((h) => h.gainPercent <= -15).map((h) => ({ symbol: h.symbol, gainPct: round1(h.gainPercent) }));
  const result: RiskDeepDive = {
    cashPct: round1(acctPct(Math.max(0, summary.cash))),
    topHolding: top ? { symbol: top.symbol, pct: round1(acctPct(top.marketValue)) } : null,
    top3Pct: round1(acctPct(sorted.slice(0, 3).reduce((s, h) => s + h.marketValue, 0))),
    effectiveHoldings: hhi > 0 ? round1(1 / hhi) : 0,
    holdings: positions.length,
    topSector,
    sectors,
    deepLosers,
    notes: [],
    level: "low",
  };
  const notes: string[] = [];
  let points = 0;
  if (result.topHolding && result.topHolding.pct > DISCIPLINE_RULES.maxPositionPct) {
    notes.push(`${result.topHolding.symbol} is ${result.topHolding.pct}% of your account, above the ~${DISCIPLINE_RULES.maxPositionPct}% single-position guideline used in Sentia's lessons.`);
    points += 2;
  }
  if (result.holdings >= 2 && result.effectiveHoldings < 3) {
    notes.push(`Your ${result.holdings} positions behave like about ${result.effectiveHoldings} equal-sized ones, because a few dominate.`);
    points += 1;
  }
  if (topSector && !BROAD_FUND_SECTORS.includes(topSector.sector) && topSector.percent >= 50 && result.holdings > 1) {
    notes.push(`${round1(topSector.percent)}% of your invested money is in ${topSector.sector}, so one industry's news moves most of your account.`);
    points += 1;
  }
  if (deepLosers.length) notes.push(`${deepLosers.length} position${deepLosers.length === 1 ? " is" : "s are"} down 15% or more. A review of the original thesis can help separate patience from hope.`);
  if (result.cashPct >= 60) notes.push(`${result.cashPct}% is in cash: low risk, but most of the account isn't practising yet.`);
  if (!notes.length && result.holdings) notes.push("No single position, sector or loss stands out. Concentration looks balanced for practice.");
  result.notes = notes;
  result.level = points >= 3 ? "high" : points >= 1 ? "moderate" : "low";
  return result;
}
