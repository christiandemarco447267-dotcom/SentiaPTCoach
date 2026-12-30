"use client";

import { useEffect, useState } from "react";
import { Newspaper } from "lucide-react";
import { NEWS_ATTRIBUTION } from "@/lib/news";
import { useNews } from "@/lib/use-news";
import { NewsList, NewsRowsSkeleton } from "./news-list";

/**
 * Dec 29, 2026: the latest 3 headlines for one stock (Trade, selected symbol) or for each stock being
 * compared (Compare). Loads on its own; space for the rows is reserved while it does.
 */
export function StockNews({ symbols, title, testId = "stock-news" }: { symbols: readonly string[]; title?: string; testId?: string }) {
  const { view, now, reload } = useNews(symbols, { per: 3, limit: 3 * symbols.length, enabled: symbols.length > 0 });
  if (symbols.length === 0) return null;
  const many = symbols.length > 1;
  const heading = title ?? (many ? "In the news" : `${symbols[0]} in the news`);
  return (
    <section className="stack gap-sm stock-news" aria-label={heading} data-testid={testId}>
      <h3 className="row gap-sm small" style={{ margin: 0, fontSize: "0.95rem" }}>
        <Newspaper size={16} aria-hidden="true" /> {heading}
      </h3>
      {view.status === "loading" ? (
        <NewsRowsSkeleton rows={many ? 2 : 3} />
      ) : view.status === "ready" ? (
        many ? (
          <div className="stack gap-sm">
            {symbols.map((s) => {
              const list = view.data.bySymbol[s] ?? [];
              return (
                <div key={s} className="stack" style={{ gap: 4 }}>
                  <span className="news-ticker" style={{ width: "fit-content" }}>
                    {s}
                  </span>
                  {list.length ? <NewsList items={list} now={now} showSymbol={false} /> : <span className="small muted">{view.data.pending.includes(s) ? "Headlines are on their way." : "No headlines in the past week."}</span>}
                </div>
              );
            })}
          </div>
        ) : (view.data.bySymbol[symbols[0] ?? ""] ?? []).length ? (
          <NewsList items={view.data.bySymbol[symbols[0] ?? ""] ?? []} now={now} showSymbol={false} showSummary testId={`${testId}-list`} />
        ) : (
          <span className="small muted" data-testid={`${testId}-empty`}>
            {view.data.pending.length ? "Headlines are on their way. Check back in a minute." : `No headlines for ${symbols[0]} in the past week.`}
          </span>
        )
      ) : (
        <span className="small muted row wrap gap-sm" data-testid={`${testId}-error`}>
          {view.status === "offline" ? "You're offline. Headlines load when you're back online." : "Headlines aren't available right now."}
          {view.status === "error" ? (
            <button type="button" className="btn btn-sm" onClick={reload}>
              Try again
            </button>
          ) : null}
        </span>
      )}
      <p className="news-attrib small muted">{NEWS_ATTRIBUTION}</p>
    </section>
  );
}

/** Trade: the selected stock's latest headlines, after a short pause in typing. */
export function TradeNews({ symbol }: { symbol: string }) {
  const [shown, setShown] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setShown(symbol), 700);
    return () => clearTimeout(t);
  }, [symbol]);
  return (
    <div className="panel stack gap-sm trade-news-panel">
      {shown && shown === symbol ? <StockNews symbols={[shown]} testId="trade-news" /> : <NewsRowsSkeleton rows={3} />}
    </div>
  );
}

/** Compare: headlines for every stock in the comparison, loaded when opened. */
export function CompareNews({ symbols }: { symbols: readonly string[] }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="cmp-news" onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)} data-testid="compare-news">
      <summary className="small">Headlines for these stocks</summary>
      {open ? <StockNews symbols={symbols} title="Latest 3 per stock" testId="compare-news-body" /> : null}
    </details>
  );
}
