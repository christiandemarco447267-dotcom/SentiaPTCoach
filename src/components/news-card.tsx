"use client";

import { Newspaper, RefreshCw, WifiOff } from "lucide-react";
import { NEWS_ATTRIBUTION, newsSymbols } from "@/lib/news";
import { useNews } from "@/lib/use-news";
import { useApp } from "@/lib/store";
import { NewsList, NewsRowsSkeleton } from "./news-list";

const HOME_ROWS = 5;

/**
 * Dec 29, 2026: Home card "Your stocks in the news" — the newest ~5 headlines across the user's holdings
 * and watchlist (a small "Market today" list when they have neither). Height is reserved so nothing
 * below it moves when the headlines arrive.
 */
export function NewsCard() {
  const { state } = useApp();
  const symbols = newsSymbols(state);
  const market = symbols.length === 0;
  const { view, now, reload } = useNews(symbols, { per: 3, limit: HOME_ROWS, enabled: Boolean(state) });
  const title = market ? "Market today" : "Your stocks in the news";
  const data = view.status === "ready" ? view.data : null;
  const items = data ? data.items.slice(0, HOME_ROWS) : [];

  return (
    <section className="panel stack gap-sm news-card" aria-labelledby="news-card-title" data-testid="news-card">
      <div className="row between wrap gap-sm">
        <h2 id="news-card-title" className="row gap-sm" style={{ fontSize: "1.05rem" }}>
          <Newspaper size={18} aria-hidden="true" /> {title}
        </h2>
        {view.status === "ready" ? (
          <button type="button" className="btn btn-icon btn-sm" onClick={reload} aria-label="Refresh headlines">
            <RefreshCw size={14} aria-hidden="true" />
          </button>
        ) : null}
      </div>
      {market ? <p className="small muted" style={{ margin: 0 }}>Buy or star a stock to see headlines about your own stocks here.</p> : null}
      <div className="news-body" aria-live="polite" aria-busy={view.status === "loading"}>
        {view.status === "loading" ? (
          <>
            <NewsRowsSkeleton rows={HOME_ROWS} />
            <span className="sr-only">Loading headlines</span>
          </>
        ) : view.status === "offline" ? (
          <div className="news-state small muted" data-testid="news-offline">
            <WifiOff size={16} aria-hidden="true" /> You&apos;re offline. Headlines load when you&apos;re back online.
          </div>
        ) : view.status === "error" || view.status === "off" ? (
          <div className="news-state small muted" data-testid="news-error">
            <span>Headlines aren&apos;t available right now.</span>
            {view.status === "error" ? (
              <button type="button" className="btn btn-sm" onClick={reload}>
                Try again
              </button>
            ) : null}
          </div>
        ) : items.length === 0 ? (
          <div className="news-state small muted" data-testid="news-empty">
            {data?.pending.length ? "Headlines are on their way. Check back in a minute." : market ? "No market headlines right now." : "No headlines for your stocks in the past week."}
          </div>
        ) : (
          <NewsList items={items} now={now} showSymbol={!market} testId="news-card-list" />
        )}
      </div>
      <p className="news-attrib small muted" data-testid="news-attribution">
        {NEWS_ATTRIBUTION}
      </p>
    </section>
  );
}
