"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { ShieldCheck } from "lucide-react";
import { cashShortText, previewDiscipline, type CashShort, type HypoTrade } from "@/lib/discipline-preview";
import { formatNumber } from "@/lib/format";
import { useApp } from "@/lib/store";

/** Waits `ms` after the last change (typing a quantity) before recomputing. */
function useDebounced<T>(value: T, key: string, ms: number): T {
  const [state, setState] = useState<{ key: string; value: T }>({ key, value });
  useEffect(() => {
    if (key === state.key) return;
    const t = window.setTimeout(() => setState({ key, value }), ms);
    return () => window.clearTimeout(t);
  }, [key, value, ms, state.key]);
  return state.value;
}

/**
 * "Discipline Score: 60 → 58 · new holding without a thesis or stop" for the trade(s) being typed
 * (Trade form) or reviewed (basket). Pure preview on a copy of the portfolio; nothing is saved.
 */
export function DisciplinePreviewLine({
  trades,
  testId = "disc-preview",
  amountMode = false,
  basket = false,
  onUseMax,
}: {
  trades: HypoTrade[];
  testId?: string;
  /** The Trade form is in $ Amount mode: the shortfall reads as a dollar amount. */
  amountMode?: boolean;
  /** Basket review: name each short line ("after the lines before it"). */
  basket?: boolean;
  /** Dec 29, 2026: tap "Use max" on a cash shortfall. */
  onUseMax?: (short: CashShort) => void;
}) {
  const { state, summary, market } = useApp();
  const key = JSON.stringify(trades);
  const debounced = useDebounced(trades, key, 150);
  const hasQuotes = market.quotes.length > 0;
  const preview = useMemo(() => {
    if (!state || !summary || !debounced.length) return null;
    // eslint-disable-next-line react-hooks/purity -- the 30-day bias window is relative to "now" by design
    return previewDiscipline(state, summary, debounced, Date.now());
  }, [state, summary, debounced]);
  // An emptied form (e.g. right after a fill) hides the line at once instead of after the debounce.
  if (!trades.length || !preview || !hasQuotes) return null;
  const { before, after, delta, reason, keepHint, fixSymbol, fix, short } = preview;
  if (short.length) {
    // Dec 29, 2026: a buy bigger than the cash never previews a weight (it read "VTI would be 133%").
    return (
      <div className="disc-preview small" role="status" aria-live="polite" data-testid={testId} data-short={short.length}>
        {short.map((s, i) => (
          <span key={`${s.ref ?? s.symbol}-${i}`} className="row wrap gap-sm" style={{ alignItems: "center" }} data-testid={`${testId}-short`} data-max={s.maxShares}>
            <ShieldCheck size={15} aria-hidden="true" />
            <strong className="loss">
              {basket ? `${s.symbol} ×${formatNumber(s.shares)}: ` : ""}
              {cashShortText(s, amountMode)}
              {basket && s.maxShares > 0 ? " after the trades before it" : ""}
            </strong>
            {onUseMax && s.maxShares > 0 ? (
              <button type="button" className="btn btn-sm" data-testid={`${testId}-use-max`} onClick={() => onUseMax(s)}>
                Use max ({formatNumber(s.maxShares)})
              </button>
            ) : null}
          </span>
        ))}
        <span className="dim">The Discipline Score preview shows once the buy fits your cash.</span>
      </div>
    );
  }
  const sym = fixSymbol ? encodeURIComponent(fixSymbol) : "";
  return (
    <div className="disc-preview small" role="status" aria-live="polite" data-testid={testId} data-before={before} data-after={after}>
      <span className="row gap-sm" style={{ alignItems: "center" }}>
        <ShieldCheck size={15} aria-hidden="true" />
        <strong>
          Discipline Score: {before} → {after}
        </strong>
        <span className={delta < 0 ? "loss" : delta > 0 ? "gain" : "dim"}>{delta === 0 ? "(no change)" : `(${delta > 0 ? "+" : "−"}${Math.abs(delta)})`}</span>
      </span>
      {reason && delta !== 0 ? <span className="muted">Main reason: {reason}.</span> : null}
      {keepHint ? (
        <span className="dim" data-testid={`${testId}-hint`}>
          {keepHint}{" "}
          {fix?.thesis && sym ? (
            <Link className="text-link" href={`/app/thesis?symbol=${sym}`}>
              Write thesis
            </Link>
          ) : null}
          {fix?.guard && sym ? (
            <>
              {fix.thesis ? " · " : ""}
              <Link className="text-link" href={`/app/watchlist?alert=${sym}`}>
                Set alert
              </Link>
            </>
          ) : null}
        </span>
      ) : null}
    </div>
  );
}
