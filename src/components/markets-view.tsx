"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { RefreshCw } from "lucide-react";
import { formatCurrency, formatPercent } from "@/lib/format";
import { DEMO_UNIVERSE, nameForSymbol, priceSourceOf } from "@/lib/market";
import { quoteMap } from "@/lib/portfolio";
import { useApp, useQuoteWatch } from "@/lib/store";
import { isValidSymbol, normalizeSymbol } from "@/lib/validation";
import { feedHealth, formatAsOfET } from "@/lib/live-quotes";
import { SymbolSearch } from "./symbol-search";
import { StockExplorer } from "./stock-explorer";
import { MarketBreakdown } from "./market-breakdown";
import { DemoPricesBadge, Loading, Panel, PageHeader, PriceSkeleton, QuoteBadge, Sparkline, StarButton } from "./ui";

const MARKET_LIST = DEMO_UNIVERSE.map((e) => e.symbol);

/** Dec 29, 2026: the Markets page has three views; ?view=explore / ?view=sectors opens one directly. */
export type MarketsTab = "prices" | "explore" | "sectors";
const TABS: { key: MarketsTab; label: string }[] = [
  { key: "prices", label: "Prices" },
  { key: "explore", label: "Find stocks" },
  { key: "sectors", label: "Sectors" },
];
export function tabFromSearch(search: string): MarketsTab {
  const v = new URLSearchParams(search).get("view");
  return v === "explore" || v === "sectors" ? v : "prices";
}

export function MarketsView() {
  const { ready, state, quotes, market, refreshMarket } = useApp();
  const router = useRouter();
  const [search, setSearch] = useState("");
  // The page shows its loading state until the saved account is read (after hydration), so reading the
  // URL here can't cause a hydration mismatch.
  const [tab, setTab] = useState<MarketsTab>(() => (typeof window === "undefined" ? "prices" : tabFromSearch(window.location.search)));
  const pickTab = (t: MarketsTab) => {
    setTab(t);
    const url = new URL(window.location.href);
    if (t === "prices") url.searchParams.delete("view");
    else url.searchParams.set("view", t);
    window.history.replaceState(window.history.state, "", url.toString());
  };
  const prices = useMemo(() => quoteMap(quotes), [quotes]);

  const symbols = useMemo(() => {
    const held = state ? state.holdings.map((h) => normalizeSymbol(h.symbol)) : [];
    const universe = DEMO_UNIVERSE.map((e) => e.symbol);
    return Array.from(new Set([...universe, ...held]));
  }, [state]);
  // The built-in names are last in the background refresh; ask for them while this list is shown (F14).
  useQuoteWatch(MARKET_LIST);

  if (!ready || !state) return <Loading />;

  // Backup, delayed or saved prices are labelled as such, never as a healthy live feed (F25).
  const health = feedHealth(market);
  const statusText =
    market.feed === "live"
      ? health.label
      : market.status === "error"
        ? "Market unavailable — showing last data"
        : market.status === "loading"
          ? "Loading prices…"
          : "Simulated prices · auto-updating every 15s";
  const simulated = priceSourceOf(market) === "demo" || priceSourceOf(market) === "mixed";
  const missing = market.missing ?? [];

  return (
    <div className="stack gap-lg animate-in">
      <PageHeader
        title="Markets"
        subtitle="Prices, a stock finder by sector, size and dividend, and how the market splits by sector. For learning, not advice."
        action={
          <button className="btn btn-sm" onClick={refreshMarket}>
            <RefreshCw size={15} /> Refresh
          </button>
        }
      />

      <Panel className="stack gap-sm">
        <label htmlFor="markets-search" className="row gap-sm">
          <strong>Find a ticker</strong>
          <span className="small dim">Type a symbol or company, use ↑ ↓ and Enter to open it in Trade.</span>
        </label>
        <form
          className="row gap-sm"
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            const sym = normalizeSymbol(search);
            if (isValidSymbol(sym)) router.push(`/app/trade?symbol=${encodeURIComponent(sym)}`);
          }}
        >
          <SymbolSearch
            id="markets-search"
            value={search}
            onChange={setSearch}
            onPick={(entry) => router.push(`/app/trade?symbol=${encodeURIComponent(entry.symbol)}`)}
            placeholder="Search e.g. AAPL or Apple"
            ariaLabel="Search tickers"
            className="grow"
          />
          <button type="submit" className="btn btn-primary" disabled={!isValidSymbol(normalizeSymbol(search))}>
            Open
          </button>
        </form>
      </Panel>

      <div className="segmented mx-tabs" role="tablist" aria-label="Markets view">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            id={`mx-tab-${t.key}`}
            aria-selected={tab === t.key}
            aria-controls="mx-tabpanel"
            className={tab === t.key ? "active" : ""}
            onClick={() => pickTab(t.key)}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div id="mx-tabpanel" role="tabpanel" aria-labelledby={`mx-tab-${tab}`} className="stack gap-lg">
      {tab === "explore" ? (
        <Panel className="stack gap-md">
          <div className="stack" style={{ gap: 4 }}>
            <strong>Find stocks</strong>
            <span className="small muted">Filter Sentia’s list of well-known US stocks and ETFs by sector, industry, size, dividend or what they sell.</span>
          </div>
          <StockExplorer />
        </Panel>
      ) : null}
      {tab === "sectors" ? <MarketBreakdown /> : null}
      {tab === "prices" ? (
      <>
      <Panel className="row between wrap gap-sm">
        <span className="row wrap gap-sm">
          <span className={`pill ${market.status === "error" || health.level === "backup" || health.level === "saved" ? "" : "pill-primary"}`} title={health.detail}>
            {statusText}
          </span>
          <DemoPricesBadge />
        </span>
        {market.updatedAt ? <span className="small dim">Updated {formatAsOfET(market.updatedAt)}</span> : null}
        {simulated ? (
          <p className="small muted" style={{ flexBasis: "100%", margin: 0 }}>
            {market.demoReason === "unreachable"
              ? "The live price service can't be reached right now, so these prices are simulated. Pending orders and price alerts are paused until real prices return."
              : "These prices are simulated for practice and are not real market data."}
          </p>
        ) : (
          <p className="small muted" style={{ flexBasis: "100%", margin: 0 }}>
            {health.level === "backup" || health.level === "delayed" || health.level === "saved" ? `${health.detail} ` : ""}
            Real market prices, simulated trades. Each price shows its source: <strong>Real price</strong> (current) or{" "}
            <strong>Real price · delayed</strong> (may lag), times in New York
            (ET).
            {missing.length ? ` No price available for: ${missing.join(", ")}.` : ""}
          </p>
        )}
      </Panel>

      <Panel>
        <div className="list">
          {symbols.map((symbol) => {
            const quote = prices.get(symbol);
            const change = quote?.changePercent ?? 0;
            return (
              <div key={symbol} className="list-row">
                <span className="sym-badge">{symbol.slice(0, 4)}</span>
                <div className="grow stack" style={{ gap: 2 }}>
                  <strong>{symbol}</strong>
                  <span className="small muted">{nameForSymbol(symbol)}</span>
                </div>
                <Sparkline symbol={symbol} />
                <div className="stack" style={{ alignItems: "flex-end", gap: 2 }}>
                  <strong>{quote ? formatCurrency(quote.price) : market.status === "loading" ? <PriceSkeleton /> : "—"}</strong>
                  <span className={`small ${change >= 0 ? "gain" : "loss"}`}>{quote ? formatPercent(change, true) : market.status === "loading" ? <PriceSkeleton width="3em" /> : "no price"}</span>
                  {quote ? <QuoteBadge quote={quote} /> : null}
                </div>
                <div className="row gap-sm">
                  <StarButton symbol={symbol} />
                  <Link
                    href={`/app/trade?symbol=${encodeURIComponent(symbol)}`}
                    className="btn btn-sm"
                    aria-label={`Trade ${symbol}`}
                  >
                    Trade
                  </Link>
                </div>
              </div>
            );
          })}
        </div>
      </Panel>
      </>
      ) : null}
      </div>
    </div>
  );
}
