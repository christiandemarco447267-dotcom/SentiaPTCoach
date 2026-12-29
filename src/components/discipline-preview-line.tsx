"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { ShieldCheck } from "lucide-react";
import { previewDiscipline, type HypoTrade } from "@/lib/discipline-preview";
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
export function DisciplinePreviewLine({ trades, testId = "disc-preview" }: { trades: HypoTrade[]; testId?: string }) {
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
  const { before, after, delta, reason, keepHint, fixSymbol, fix } = preview;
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
