// Market breakdown for the Markets page (Dec 29, 2026): how the S&P 500 splits by sector, how each
// sector fund has done, and how the user's own paper mix compares. Pure; unit-tested.
//
// Sector weights: a published table (no free live source gives index weights), shown with its date and
// source. Source: "Sector performance and concentration statistics", Schwab Center for Financial Research,
// weighting in the S&P 500 as of Nov 30, 2026 (GICS sectors; rounded, so they add to 100.2%).
// https://www.schwab.com/learn/story/stock-sector-outlook
import type { Sector } from "./sectors";
import type { SectorFund } from "./fundamentals";

export const SP500_WEIGHTS_AS_OF = "2026-11-30";
export const SP500_WEIGHTS_SOURCE = "Schwab Center for Financial Research, S&P 500 sector weights";
export const SP500_WEIGHTS_URL = "https://www.schwab.com/learn/story/stock-sector-outlook";

export type MarketSector = {
  /** GICS name as published. */
  name: string;
  /** Sentia's sector bucket (sectors.ts) for the same sector. */
  sector: Sector;
  /** SPDR sector fund that tracks it. */
  etf: string;
  /** Percent of the S&P 500. */
  weight: number;
};

export const SP500_SECTORS: readonly MarketSector[] = [
  { name: "Information Technology", sector: "Technology", etf: "XLK", weight: 35.0 },
  { name: "Financials", sector: "Financials", etf: "XLF", weight: 12.6 },
  { name: "Health Care", sector: "Health Care", etf: "XLV", weight: 10.5 },
  { name: "Consumer Discretionary", sector: "Consumer Discretionary", etf: "XLY", weight: 9.8 },
  { name: "Communication Services", sector: "Communication Services", etf: "XLC", weight: 9.2 },
  { name: "Industrials", sector: "Industrials", etf: "XLI", weight: 8.4 },
  { name: "Consumer Staples", sector: "Consumer Staples", etf: "XLP", weight: 5.2 },
  { name: "Energy", sector: "Energy", etf: "XLE", weight: 3.6 },
  { name: "Utilities", sector: "Utilities", etf: "XLU", weight: 2.2 },
  { name: "Real Estate", sector: "Real Estate", etf: "XLRE", weight: 1.9 },
  { name: "Materials", sector: "Materials", etf: "XLB", weight: 1.8 },
];

/** Chart colors, one per slice (work on the dark glass and the light theme). */
export const SLICE_COLORS = [
  "#8b5cf6",
  "#22d3ee",
  "#f472b6",
  "#f59e0b",
  "#34d399",
  "#60a5fa",
  "#a3e635",
  "#fb7185",
  "#c084fc",
  "#2dd4bf",
  "#fbbf24",
  "#94a3b8",
  "#e879f9",
  "#4ade80",
] as const;

export type Slice = { label: string; value: number; color: string };

export function marketSlices(): Slice[] {
  return SP500_SECTORS.map((s, i) => ({ label: s.name, value: s.weight, color: SLICE_COLORS[i % SLICE_COLORS.length] as string }));
}

export type Period = "r1m" | "r3m" | "rYtd";
export const PERIOD_LABELS: Record<Period, string> = { r1m: "1 month", r3m: "3 months (13 weeks)", rYtd: "Year to date" };

/** Sector funds sorted by a period's return (missing values last). */
export function sortByReturn(funds: readonly SectorFund[], period: Period): SectorFund[] {
  return [...funds].sort((a, b) => {
    const av = a[period];
    const bv = b[period];
    if (av === null && bv === null) return 0;
    if (av === null) return 1;
    if (bv === null) return -1;
    return bv - av;
  });
}

/** The sectors with the strongest trailing 3-month return (past performance, not a prediction). */
export function sectorMomentum(funds: readonly SectorFund[], n = 3): SectorFund[] {
  return sortByReturn(funds, "r3m")
    .filter((f) => f.r3m !== null)
    .slice(0, n);
}

/**
 * The user's paper mix by sector (positions by market value, cash as its own slice), in the same colors
 * as the market pie where the sector matches. Broad funds (VTI, VXUS, BND) stay their own slices: they
 * already hold many sectors.
 */
export function userSlices(positions: { symbol: string; value: number }[], cash: number, sectorOf: (s: string) => Sector): Slice[] {
  const totals = new Map<string, number>();
  for (const p of positions) {
    if (!(p.value > 0)) continue;
    const s = sectorOf(p.symbol);
    const label = SP500_SECTORS.find((m) => m.sector === s)?.name ?? s;
    totals.set(label, (totals.get(label) ?? 0) + p.value);
  }
  if (cash > 0) totals.set("Cash", cash);
  const sum = [...totals.values()].reduce((a, b) => a + b, 0);
  if (!(sum > 0)) return [];
  // Sector slices match the market pie; the Sentia-only buckets get their own colors (never a sector's).
  const OWN: Record<string, string> = { Cash: "#64748b", "US Broad Market": "#e879f9", International: "#fde68a", Bonds: "#a5b4fc", Other: "#cbd5e1" };
  const colorFor = (label: string) => {
    const idx = SP500_SECTORS.findIndex((m) => m.name === label);
    return idx >= 0 ? (SLICE_COLORS[idx] as string) : (OWN[label] ?? "#cbd5e1");
  };
  return [...totals.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([label, v]) => ({ label, value: Math.round((v / sum) * 1000) / 10, color: colorFor(label) }));
}

/** Plain-language differences between the user's invested mix and the market (biggest gaps first). */
export function mixGaps(user: Slice[], max = 3): { label: string; user: number; market: number; diff: number }[] {
  const invested = user.filter((s) => s.label !== "Cash");
  const total = invested.reduce((a, s) => a + s.value, 0);
  if (!(total > 0)) return [];
  const rows = SP500_SECTORS.map((m) => {
    const u = invested.find((s) => s.label === m.name);
    const userPct = u ? Math.round((u.value / total) * 1000) / 10 : 0;
    return { label: m.name, user: userPct, market: m.weight, diff: Math.round((userPct - m.weight) * 10) / 10 };
  });
  return rows.sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff)).slice(0, max);
}
