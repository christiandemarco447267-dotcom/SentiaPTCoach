"use client";

// Markets → Sectors (Dec 29, 2026): the S&P 500 by sector (published weights with their date), how each
// sector fund has done over 1 month / 3 months / year to date (real ETF prices), what has gained the most
// lately (past performance, not a prediction) and the user's own paper mix next to the market.
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { asOfLabel, explorerRows, fetchSectors, momentumLeaders, pctOrDash, type SectorAnswer } from "@/lib/fundamentals";
import { formatPercent, formatPoints } from "@/lib/format";
import {
  marketSlices,
  mixGaps,
  PERIOD_LABELS,
  sectorMomentum,
  sortByReturn,
  SP500_SECTORS,
  SP500_WEIGHTS_AS_OF,
  SP500_WEIGHTS_SOURCE,
  SP500_WEIGHTS_URL,
  userSlices,
  type Period,
} from "@/lib/market-breakdown";
import { sectorOf } from "@/lib/sectors";
import { useApp } from "@/lib/store";
import { DonutChart, ReturnBars } from "./market-charts";
import { useUniverse } from "./stock-explorer";
import { Panel } from "./ui";

export function MarketBreakdown() {
  const { summary } = useApp();
  const [sectors, setSectors] = useState<SectorAnswer | null>(null);
  const [status, setStatus] = useState<"loading" | "ok" | "error">("loading");
  const [period, setPeriod] = useState<Period>("r3m");
  const universe = useUniverse();

  useEffect(() => {
    let alive = true;
    void fetchSectors().then((d) => {
      if (!alive) return;
      setSectors(d);
      setStatus(d ? "ok" : "error");
    });
    return () => {
      alive = false;
    };
  }, []);

  const market = useMemo(() => marketSlices(), []);
  const mine = useMemo(
    () => (summary ? userSlices(summary.holdings.map((h) => ({ symbol: h.symbol, value: h.marketValue })), summary.cash, sectorOf) : []),
    [summary],
  );
  const gaps = useMemo(() => mixGaps(mine), [mine]);
  const sorted = useMemo(() => (sectors ? sortByReturn(sectors.funds, period) : []), [sectors, period]);
  const hot = useMemo(() => (sectors ? sectorMomentum(sectors.funds) : []), [sectors]);
  const hotStocks = useMemo(() => momentumLeaders(explorerRows(universe.data?.rows ?? [])), [universe.data]);
  const nameOf = (etf: string) => SP500_SECTORS.find((s) => s.etf === etf)?.name ?? etf;
  const r1mRange = sectors?.funds.find((f) => f.r1mFrom && f.r1mTo);

  return (
    <div className="stack gap-lg" data-testid="market-breakdown">
      <div className="grid grid-2">
        <Panel className="stack gap-md">
          <DonutChart
            id="mx-market-pie"
            title="The S&P 500 by sector"
            slices={market}
            caption={
              <>
                Share of the index by market value, as of {asOfLabel(SP500_WEIGHTS_AS_OF)}. Source:{" "}
                <a href={SP500_WEIGHTS_URL} target="_blank" rel="noopener noreferrer">
                  {SP500_WEIGHTS_SOURCE}
                </a>{" "}
                (rounded, so they add to about 100%). Updated by hand each month, not live.
              </>
            }
          />
        </Panel>
        <Panel className="stack gap-md">
          {mine.length ? (
            <DonutChart
              id="mx-mine-pie"
              title="Your mix vs the market"
              slices={mine}
              caption={
                <>
                  Your paper portfolio by sector at today’s prices, cash included. Broad funds like VTI, VXUS and BND already hold many sectors, so they get their own slice.
                  {gaps.length ? (
                    <ul className="mx-gaps">
                      {gaps.map((g) => (
                        <li key={g.label}>
                          {g.label}: you {formatPercent(g.user, false, 1)} of invested money vs market {formatPercent(g.market, false, 1)} ({formatPoints(g.diff, 1)})
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </>
              }
            />
          ) : (
            <div className="stack gap-sm">
              <strong className="mx-chart-title">Your mix vs the market</strong>
              <p className="small muted" style={{ margin: 0 }}>
                Your paper portfolio has no positions yet. Make a practice trade and your mix shows up here next to the market.
              </p>
              <Link href="/app/trade" className="btn btn-sm" style={{ alignSelf: "flex-start" }}>
                Go to Trade
              </Link>
            </div>
          )}
        </Panel>
      </div>

      <Panel className="stack gap-md">
        <div className="row between wrap gap-sm">
          <strong>Sector performance</strong>
          <div className="segmented segmented-sm" role="group" aria-label="Period">
            {(Object.keys(PERIOD_LABELS) as Period[]).map((p) => (
              <button key={p} type="button" className={period === p ? "active" : ""} aria-pressed={period === p} onClick={() => setPeriod(p)}>
                {p === "r1m" ? "1M" : p === "r3m" ? "3M" : "YTD"}
              </button>
            ))}
          </div>
        </div>
        {status === "loading" ? (
          <p className="small muted">Loading sector fund prices…</p>
        ) : status === "error" || !sectors ? (
          <p className="small muted">Sector returns are unavailable right now. The sector weights above don’t need live data.</p>
        ) : (
          <ReturnBars
            id="mx-sector-bars"
            title={`Price return of each SPDR sector fund, ${PERIOD_LABELS[period].toLowerCase()}`}
            bars={[
              ...sorted.map((f) => ({ label: nameOf(f.etf), sub: f.etf, value: f[period] })),
              ...(sectors.benchmark ? [{ label: "S&P 500", sub: "SPY", value: sectors.benchmark[period] }] : []),
            ]}
            caption={
              period === "r1m"
                ? `1 month: closing prices ${asOfLabel(r1mRange?.r1mFrom)} → ${asOfLabel(r1mRange?.r1mTo)}, ${sectors.sources.r1m}. Price only, dividends not included. “—” = not available.`
                : `${PERIOD_LABELS[period]}: ${sectors.sources.r3m}, as of ${asOfLabel(sectors.asOf)}. Price only, dividends not included. “—” = not available.`
            }
          />
        )}
      </Panel>

      <Panel className="stack gap-md" testId="momentum">
        <div className="stack" style={{ gap: 4 }}>
          <strong>Gaining momentum</strong>
          <span className="small mx-note">Past performance, not a prediction.</span>
        </div>
        <div className="grid grid-2">
          <div className="stack gap-sm">
            <span className="small muted">Sectors with the biggest 3-month gains</span>
            {hot.length ? (
              <ol className="mx-rank">
                {hot.map((f) => (
                  <li key={f.etf}>
                    <span className="grow">
                      {nameOf(f.etf)} <span className="small dim">({f.etf})</span>
                    </span>
                    <strong className={(f.r3m ?? 0) >= 0 ? "gain" : "loss"}>{pctOrDash(f.r3m, true)}</strong>
                  </li>
                ))}
              </ol>
            ) : (
              <span className="small dim">—</span>
            )}
          </div>
          <div className="stack gap-sm">
            <span className="small muted">Stocks on Sentia’s list with the biggest 13-week gains</span>
            {hotStocks.length ? (
              <ol className="mx-rank">
                {hotStocks.map((r) => (
                  <li key={r.symbol}>
                    <Link className="grow" href={`/app/trade?symbol=${encodeURIComponent(r.symbol)}`}>
                      {r.symbol} <span className="small dim">{r.name}</span>
                    </Link>
                    <strong className={(r.return13w ?? 0) >= 0 ? "gain" : "loss"}>{pctOrDash(r.return13w, true)}</strong>
                  </li>
                ))}
              </ol>
            ) : (
              <span className="small dim">{universe.loading ? "Loading…" : "—"}</span>
            )}
          </div>
        </div>
        <p className="small dim" style={{ margin: 0 }}>
          Trailing price returns from Finnhub{sectors ? `, as of ${asOfLabel(sectors.asOf)}` : ""}. Strong recent gains can reverse; this list is for learning how markets move, not a signal to trade.
        </p>
      </Panel>
    </div>
  );
}
