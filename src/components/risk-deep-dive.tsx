"use client";

import { ShieldAlert } from "lucide-react";
import { riskDeepDive } from "@/lib/risk-deep-dive";
import { useApp } from "@/lib/store";
import { Panel } from "./ui";
import { PlanPill } from "./plan-gate";

/** Elite: risk & concentration deep-dive for the paper portfolio. */
export function RiskDeepDivePanel() {
  const { summary } = useApp();
  if (!summary || !summary.holdings.length) return null;
  const r = riskDeepDive(summary);
  const levelLabel = r.level === "high" ? "Concentrated" : r.level === "moderate" ? "Somewhat concentrated" : "Balanced";
  return (
    <Panel className="stack gap-md" aria-labelledby="risk-dive-title">
      <div className="row between wrap gap-sm">
        <strong id="risk-dive-title" className="row gap-sm">
          <ShieldAlert size={18} /> Risk &amp; concentration deep-dive <PlanPill plan="elite" />
        </strong>
        <span className={`pill pill-compact ${r.level === "high" ? "pill-loss" : ""}`}>{levelLabel}</span>
      </div>
      <div className="bench-stats bench-stats-4">
        <div className="bench-stat stack" style={{ gap: 2 }}>
          <span className="small muted">Largest position</span>
          <strong>{r.topHolding ? `${r.topHolding.symbol} · ${r.topHolding.pct}%` : "—"}</strong>
        </div>
        <div className="bench-stat stack" style={{ gap: 2 }}>
          <span className="small muted">Top 3 positions</span>
          <strong>{r.top3Pct}%</strong>
        </div>
        <div className="bench-stat stack" style={{ gap: 2 }}>
          <span className="small muted">Effective holdings</span>
          <strong>
            {r.effectiveHoldings} <span className="small muted">of {r.holdings}</span>
          </strong>
        </div>
        <div className="bench-stat stack" style={{ gap: 2 }}>
          <span className="small muted">Top sector</span>
          <strong>{r.topSector ? `${r.topSector.sector} · ${Math.round(r.topSector.percent)}%` : "—"}</strong>
        </div>
      </div>
      <ul className="small" style={{ margin: 0, paddingLeft: 18, lineHeight: 1.7 }}>
        {r.notes.map((n) => (
          <li key={n}>{n}</li>
        ))}
      </ul>
      <span className="small dim">Percentages are of your whole paper account (cash {r.cashPct}%). Educational only, not investment advice.</span>
    </Panel>
  );
}
