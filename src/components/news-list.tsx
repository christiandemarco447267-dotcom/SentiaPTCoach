"use client";

import { ExternalLink } from "lucide-react";
import { markNewsViewed, timeAgo, type NewsItem } from "@/lib/news";

/**
 * Dec 29, 2026: a list of headlines (Home card, Trade, Compare). Each opens the publisher in a new tab;
 * opening one is remembered on this device for the "Is this your plan, or the news?" prompt.
 */
export function NewsList({ items, now, showSymbol = true, showSummary = false, testId }: { items: readonly NewsItem[]; now: number; showSymbol?: boolean; showSummary?: boolean; testId?: string }) {
  return (
    <ul className="news-list" data-testid={testId}>
      {items.map((it) => (
        <li key={`${it.symbol ?? "mkt"}-${it.id}`} className="news-row">
          <a
            href={it.url}
            target="_blank"
            rel="noopener noreferrer"
            className="news-link"
            onClick={() => markNewsViewed(it)}
            aria-label={`${it.symbol ? `${it.symbol}: ` : ""}${it.headline}. ${it.source}, ${timeAgo(it.publishedAt, now)}. Opens in a new tab.`}
            data-testid="news-link"
          >
            <span className="news-meta small">
              {showSymbol && it.symbol ? <span className="news-ticker">{it.symbol}</span> : null}
              <span className="muted">{it.source}</span>
              <span className="muted" aria-hidden="true">
                ·
              </span>
              <time className="muted" dateTime={it.publishedAt} title={it.et}>
                {timeAgo(it.publishedAt, now)}
              </time>
            </span>
            <span className="news-headline">
              {it.headline}
              <ExternalLink size={13} aria-hidden="true" className="news-ext" />
            </span>
            {showSummary && it.summary ? <span className="news-summary small muted">{it.summary}</span> : null}
          </a>
        </li>
      ))}
    </ul>
  );
}

export function NewsRowsSkeleton({ rows }: { rows: number }) {
  return (
    <ul className="news-list" aria-hidden="true">
      {Array.from({ length: rows }, (_, i) => (
        <li key={i} className="news-row news-row-skel">
          <span className="skeleton" style={{ width: "38%", height: 12 }} />
          <span className="skeleton" style={{ width: "92%", height: 16 }} />
        </li>
      ))}
    </ul>
  );
}
