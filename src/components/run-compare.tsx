"use client";

// Settings → Past runs → Compare runs (Dec 25, 2026): the current run and every kept past run side by side.
// A table that scrolls sideways on a phone, with the row names pinned on the left.
import { accountSizeLong } from "@/lib/account-size";
import { formatCurrency, formatDate, formatPercent } from "@/lib/format";
import { compareRuns, type RunColumn, type RunTradeRef } from "@/lib/run-compare";
import type { AppState } from "@/lib/types";

function trade(t: RunTradeRef | null) {
  if (!t) return <span className="dim">—</span>;
  return (
    <span className="stack" style={{ gap: 0 }}>
      <span className={t.gain >= 0 ? "gain" : "loss"}>
        {t.symbol} {formatCurrency(t.gain)}
      </span>
      <span className="small dim">{formatDate(t.at)}</span>
    </span>
  );
}

const ROWS: { label: string; cell: (c: RunColumn) => React.ReactNode }[] = [
  { label: "Starting size", cell: (c) => (c.startingSize !== null ? accountSizeLong(c.startingSize) : "—") },
  { label: "Ending value", cell: (c) => (c.endValue !== null ? <>{formatCurrency(c.endValue)}{c.current ? <span className="small dim"> now</span> : null}</> : "—") },
  {
    label: "Return",
    cell: (c) => (c.returnPct !== null ? <span className={c.returnPct >= 0 ? "gain" : "loss"}>{formatPercent(c.returnPct, true)}</span> : "—"),
  },
  { label: "Trades", cell: (c) => c.trades.toLocaleString("en-US") },
  {
    label: "Win rate",
    cell: (c) =>
      c.winRatePct !== null ? (
        <span className="stack" style={{ gap: 0 }}>
          <span>{formatPercent(c.winRatePct, false, 0)}</span>
          <span className="small dim">
            {c.wins} of {c.closed} closed{c.partial ? "*" : ""}
          </span>
        </span>
      ) : (
        <span className="dim">No closed trades</span>
      ),
  },
  { label: "Best trade", cell: (c) => trade(c.best) },
  { label: "Worst trade", cell: (c) => trade(c.worst) },
  { label: "Dates", cell: (c) => `${formatDate(c.startedAt)} – ${c.endedAt ? formatDate(c.endedAt) : "now"}` },
];

export function RunCompare({ state, currentValue }: { state: AppState; currentValue: number | null }) {
  const cols = compareRuns(state, currentValue);
  const partial = cols.some((c) => c.partial);
  return (
    <div className="stack gap-sm" data-testid="run-compare">
      <div className="table-wrap run-compare" role="region" aria-label="Compare runs" tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th scope="col">
                <span className="sr-only">Measure</span>
              </th>
              {cols.map((c) => (
                <th key={c.key} scope="col">
                  {c.label}
                  {c.current ? <span className="pill pill-compact pill-primary run-compare-now">Current</span> : null}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {ROWS.map((row) => (
              <tr key={row.label}>
                <th scope="row">{row.label}</th>
                {cols.map((c) => (
                  <td key={c.key}>{row.cell(c)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <span className="small dim">
        Returns are in percent, so runs of different sizes compare fairly.
        {partial ? " * Win rate and best/worst trade use the trades kept with that run (the last 500 activity entries)." : ""}
      </span>
    </div>
  );
}
