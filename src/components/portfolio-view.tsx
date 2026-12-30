"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { ArrowLeftRight, Briefcase } from "lucide-react";
import { formatCurrency, formatNumber, formatPercent, formatSignedCurrency } from "@/lib/format";
import { realizedPnl, unpricedNote } from "@/lib/portfolio";
import { useApp } from "@/lib/store";
import { CsvExport } from "./settings-extras";
import { StarterBanner } from "./starter-banner";
import { PlanGate, UpgradeCard } from "./plan-gate";
import { RiskDeepDivePanel } from "./risk-deep-dive";
import { ChartSkeleton, EmptyState, PageLoading, Panel, PageHeader, Sparkline, Stat } from "./ui";
import { SymBadge, SymTitle, useCompanyNames } from "./sym-name";

const BenchmarkPanel = dynamic(() => import("./benchmark-chart").then((m) => m.BenchmarkPanel), {
  ssr: false,
  loading: () => (
    <div className="panel">
      <ChartSkeleton height={300} />
    </div>
  ),
});

/** Same for everyone: part of the static HTML with the title (drawn before the workspace loads). */
const PORTFOLIO_SUBTITLE = "Your simulated positions, valued with the latest quotes.";

export function PortfolioView() {
  const { ready, state, summary, actions } = useApp();
  useCompanyNames(summary ? summary.holdings.map((h) => h.symbol) : []);
  if (!ready || !state || !summary) return <PageLoading title="Portfolio" subtitle={PORTFOLIO_SUBTITLE} variant="portfolio" actionWidths={[188, 104]} />;

  const realized = realizedPnl(state);

  return (
    <div className="stack gap-lg animate-in">
      <PageHeader
        title="Portfolio"
        subtitle={PORTFOLIO_SUBTITLE}
        action={
          <span className="row wrap gap-sm">
            <CsvExport compact />
            <Link href="/app/trade" className="btn btn-primary">
              <ArrowLeftRight size={16} /> Trade
            </Link>
          </span>
        }
      />

      <StarterBanner />

      <div className="grid grid-4">
        <Stat label="Total value" value={formatCurrency(summary.total)} hint={unpricedNote(summary) ?? undefined} />
        <Stat label="Invested" value={formatCurrency(summary.investments)} />
        <Stat label="Cash" value={formatCurrency(summary.cash)} />
        <Stat
          label="Open-position P/L"
          value={`${formatSignedCurrency(summary.gain)}`}
          hint={`${formatPercent(summary.gainPercent, true)} vs. what you paid`}
          tone={summary.gain >= 0 ? "gain" : "loss"}
        />
      </div>

      <PlanGate feature="advancedAnalytics" fallback={<UpgradeCard feature="advancedAnalytics" title="Benchmark comparison & risk deep-dive" />}>
        <BenchmarkPanel />
        <RiskDeepDivePanel />
      </PlanGate>

      <Panel>
        <div className="row between" style={{ marginBottom: 8 }}>
          <strong>Holdings</strong>
          <span className="small muted">Realized P/L {formatSignedCurrency(realized)}</span>
        </div>
        {summary.holdings.length === 0 ? (
          <EmptyState icon={<Briefcase size={24} />} title="No positions yet" hint="Buy your first paper position and it will show up here with its value and gain." action={{ label: "Make your first trade", href: "/app/trade" }} />
        ) : (
          <div className="list">
            {summary.holdings.map((holding) => {
              const linkedThesis = state.theses.find((t) => t.id === holding.thesisId);
              return (
                <div key={holding.id} className="list-row">
                  <SymBadge symbol={holding.symbol} />
                  <div className="grow stack" style={{ gap: 2, minWidth: 0 }}>
                    <div className="row between gap-sm" style={{ minWidth: 0 }}>
                      <SymTitle symbol={holding.symbol} />
                      <span className="value-lg">{formatCurrency(holding.marketValue)}</span>
                    </div>
                    <div className="row between wrap gap-sm">
                      <span className="small muted">
                        {formatNumber(holding.shares)} sh · avg {formatCurrency(holding.avgCost)}
                        {!holding.hasQuote ? " · quote pending" : ""}
                      </span>
                      <span className="small" title="Day change · total gain vs. what you paid">
                        {holding.hasQuote ? (
                          <>
                            <span className={holding.dayChange >= 0 ? "gain" : "loss"}>{formatPercent(holding.dayChangePercent, true)} day</span>
                            <span className="muted"> · </span>
                          </>
                        ) : null}
                        {holding.hasQuote ? (
                          <span className={holding.gain >= 0 ? "gain" : "loss"}>
                            {formatSignedCurrency(holding.gain)} ({formatPercent(holding.gainPercent, true)})
                          </span>
                        ) : (
                          <span className="muted">Price unknown</span>
                        )}
                      </span>
                    </div>
                    <div className="row between wrap gap-sm" style={{ marginTop: 6 }}>
                      <select
                        className="select thesis-select"
                        title={linkedThesis ? `${linkedThesis.symbol} · ${linkedThesis.title}` : "No thesis linked"}
                        aria-label={`Link a thesis to ${holding.symbol}`}
                        value={holding.thesisId ?? ""}
                        onChange={(e) => actions.linkHoldingToThesis(holding.id, e.target.value || undefined)}
                      >
                        <option value="">No thesis linked</option>
                        {state.theses.map((thesis) => (
                          <option key={thesis.id} value={thesis.id} title={`${thesis.symbol} · ${thesis.title}`}>
                            {thesis.symbol} · {thesis.title}
                          </option>
                        ))}
                      </select>
                      <Link
                        href={`/app/trade?symbol=${encodeURIComponent(holding.symbol)}`}
                        className="btn btn-sm"
                        aria-label={`Trade ${holding.symbol}`}
                      >
                        Trade
                      </Link>
                    </div>
                    {linkedThesis ? <span className="small dim thesis-full">Thesis: {linkedThesis.title}</span> : null}
                  </div>
                  <Sparkline symbol={holding.symbol} />
                </div>
              );
            })}
          </div>
        )}
      </Panel>
    </div>
  );
}
