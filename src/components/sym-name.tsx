"use client";
// Ticker badge + company-name subtext (Dec 29, 2026). The name fills the existing one-line subtext, so a name
// arriving later never changes row height (CLS-safe).
import { useEffect, useState } from "react";
import { nameLine, rememberNames, unknownNames } from "@/lib/company-names";
import { fetchFundamentals } from "@/lib/fundamentals";

/** Ticker in a fixed 44 px badge: the whole ticker, auto-sized for 5+ characters (GOOGL, BRK.B). */
export function SymBadge({ symbol, hidden = true }: { symbol: string; hidden?: boolean }) {
  const len = Math.min(7, Math.max(4, symbol.length));
  return (
    <span className="sym-badge" data-len={len} aria-hidden={hidden || undefined}>
      {symbol}
    </span>
  );
}

/** One muted line: "West Pharmaceutical Services · 4 shares", ellipsis, full name in aria-label + title. */
export function SymName({ symbol, detail, className = "small muted" }: { symbol: string; detail?: string; className?: string }) {
  const { text, label } = nameLine(symbol, detail);
  if (!text) return null;
  return (
    <span className={`${className} sym-name`} aria-label={label} title={label} data-testid="sym-name">
      {text}
    </span>
  );
}

/** Ticker in bold with the short company name after it on the same line (rows whose subtext is already busy). */
export function SymTitle({ symbol, detail = "" }: { symbol: string; detail?: string }) {
  const { text, label } = nameLine(symbol);
  return (
    <span className="sym-title">
      <strong>
        {symbol}
        {detail}
      </strong>
      {text ? (
        <span className="small muted sym-name" aria-label={label} title={label} data-testid="sym-name">
          {text}
        </span>
      ) : null}
    </span>
  );
}

const asked = new Set<string>();

/** Looks up names Sentia doesn't have yet for these tickers (once per session); re-renders when they arrive. */
export function useCompanyNames(symbols: readonly string[]): number {
  const [version, setVersion] = useState(0);
  const key = symbols.join(",");
  useEffect(() => {
    const need = unknownNames(key ? key.split(",") : []).filter((s) => !asked.has(s));
    if (!need.length) return;
    for (const s of need) asked.add(s);
    let live = true;
    void fetchFundamentals(need, false).then((got) => {
      if (live && got && rememberNames(got.rows)) setVersion((v) => v + 1);
    });
    return () => {
      live = false;
    };
  }, [key]);
  return version;
}
