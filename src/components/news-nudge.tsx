"use client";

import { Newspaper } from "lucide-react";
import type { NudgeHit } from "@/lib/news";
import { Dialog } from "./dialog";
import { tickerArticle } from "@/lib/ticker-article";

export type NewsNudgeChoice = "plan" | "think" | "never";

/**
 * Dec 29, 2026: a gentle check before a trade (or basket add) that comes right after news on the stock.
 * Never blocks: "It's my plan" continues in one tap; "Let me think" just closes; "Don't ask again" turns
 * it off (Settings can turn it back on) and continues.
 */
export function NewsNudgeDialog({ open, symbol, hit, via, onChoose }: { open: boolean; symbol: string; hit: NudgeHit | null; via: "trade" | "basket"; onChoose: (c: NewsNudgeChoice) => void }) {
  if (!hit) return null;
  const when = hit.minutes < 1 ? "just now" : `${hit.minutes} min ago`;
  const lead = hit.reason === "viewed" ? `You opened ${tickerArticle(symbol)} ${symbol} headline ${when}` : `${symbol} was in the news ${when}`;
  return (
    <Dialog open={open} onClose={() => onChoose("think")} labelledBy="news-nudge-title" describedBy="news-nudge-desc" className="news-nudge">
      <div className="stack gap-sm" data-testid="news-nudge">
        <span className="row gap-sm eyebrow">
          <Newspaper size={16} aria-hidden="true" /> Quick check
        </span>
        <h2 id="news-nudge-title" style={{ fontSize: "1.3rem", margin: 0 }}>
          Is this your plan, or the news?
        </h2>
        <p id="news-nudge-desc" className="small muted" style={{ margin: 0 }}>
          {lead}: <q className="news-nudge-headline">{hit.headline}</q>
          {hit.source ? ` (${hit.source})` : ""}. Trades placed right after a headline are often reactions. If this {via === "basket" ? "basket add" : "trade"} was already part of your plan, carry on.
        </p>
        <div className="row wrap gap-sm">
          <button type="button" className="btn btn-primary" onClick={() => onChoose("plan")} data-testid="news-nudge-plan" autoFocus>
            It&apos;s my plan
          </button>
          <button type="button" className="btn" onClick={() => onChoose("think")} data-testid="news-nudge-think">
            Let me think
          </button>
        </div>
        <button type="button" className="link-button small muted" style={{ width: "fit-content", textDecoration: "underline" }} onClick={() => onChoose("never")} data-testid="news-nudge-never">
          Don&apos;t ask again
        </button>
      </div>
    </Dialog>
  );
}
