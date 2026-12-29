"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDownLeft, ArrowUpRight, Bell, BellPlus, BellRing, Star, Trash2 } from "lucide-react";
import { alertCrossed } from "@/lib/alerts";
import { formatCurrency, formatPercent, formatRelativeDay } from "@/lib/format";
import { nameForSymbol } from "@/lib/market";
import { quoteMap } from "@/lib/portfolio";
import { useApp, useQuoteWatch } from "@/lib/store";
import type { PriceAlert } from "@/lib/types";
import { isTradableSymbol, normalizeSymbol, parseAmount } from "@/lib/validation";
import { DemoPricesBadge, EmptyState, PageLoading, PageHeader, Panel, QuoteBadge, Sparkline, StarButton } from "./ui";
import { AlertsHelpPanel, NotificationToggle } from "./settings-extras";
import { SymbolSearch } from "./symbol-search";
import { usePlan } from "@/lib/use-plan";
import { LockTag, UpgradeCard } from "./plan-gate";

function AlertForm({ symbol, price, onDone }: { symbol: string; price?: number; onDone: () => void }) {
  const { actions } = useApp();
  const [direction, setDirection] = useState<PriceAlert["direction"]>("above");
  // Start 5% above the current price: an alert at today's exact price would fire on the next tick.
  const [value, setValue] = useState(price ? (Math.round(price * 105) / 100).toFixed(2) : "");
  const [error, setError] = useState("");

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const target = parseAmount(value);
    if (target === null || target <= 0) {
      setError("Enter a price above $0.");
      return;
    }
    if (price !== undefined && alertCrossed({ direction, price: target }, price)) {
      setError(
        `${symbol} is already ${direction === "above" ? "at or above" : "at or below"} ${formatCurrency(target)} (now ${formatCurrency(price)}), so this alert would fire right away. Pick a ${direction === "above" ? "higher" : "lower"} price or flip the direction.`,
      );
      return;
    }
    try {
      actions.addAlert({ symbol, direction, price: target });
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't add the alert.");
    }
  };

  return (
    <form className="alert-form row wrap gap-sm" onSubmit={submit} aria-label={`New price alert for ${symbol}`}>
      <span className="small muted">Alert me when {symbol} is</span>
      <select
        className="select"
        style={{ width: "auto" }}
        value={direction}
        onChange={(e) => setDirection(e.target.value as PriceAlert["direction"])}
        aria-label="Direction"
      >
        <option value="above">above</option>
        <option value="below">below</option>
      </select>
      <input
        className="input"
        style={{ width: 120 }}
        inputMode="decimal"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="$0.00"
        aria-label="Alert price"
        autoFocus
      />
      <button type="submit" className="btn btn-primary btn-sm">
        Add alert
      </button>
      <button type="button" className="btn btn-sm" onClick={onDone}>
        Cancel
      </button>
      {error ? (
        <span className="form-error" role="alert" style={{ flexBasis: "100%" }}>
          {error}
        </span>
      ) : null}
    </form>
  );
}

function AlertRow({ alert, price }: { alert: PriceAlert; price?: number }) {
  const { actions } = useApp();
  const triggered = alert.status === "triggered";
  return (
    <div className="list-row">
      <span className={`pill ${triggered ? "" : "pill-primary"}`} style={{ minWidth: 92, justifyContent: "center" }}>
        {triggered ? "Triggered" : "Active"}
      </span>
      <div className="grow stack" style={{ gap: 2 }}>
        <strong>
          {alert.symbol} {alert.direction} {formatCurrency(alert.price)}
        </strong>
        <span className="small dim">
          {triggered && alert.triggeredAt
            ? `Fired ${formatRelativeDay(alert.triggeredAt).toLowerCase()} at ${formatCurrency(alert.triggeredPrice ?? 0)}`
            : price !== undefined
              ? `Now ${formatCurrency(price)} · ${formatCurrency(Math.abs(alert.price - price))} away`
              : "Waiting for a quote"}
        </span>
      </div>
      <button
        type="button"
        className="btn btn-sm btn-icon btn-danger"
        onClick={() => actions.removeAlert(alert.id)}
        aria-label={`Delete alert ${alert.symbol} ${alert.direction} ${alert.price}`}
        title="Delete alert"
      >
        <Trash2 size={15} />
      </button>
    </div>
  );
}

function focusFirstAlertButton() {
  const btn = document.querySelector<HTMLButtonElement>("[data-alert-button]");
  if (!btn) return;
  btn.scrollIntoView({ block: "center", behavior: "smooth" });
  btn.focus({ preventScroll: true });
}

/** Same for everyone: part of the static HTML with the title (drawn before the workspace loads). */
const WATCHLIST_SUBTITLE = "Tickers you're following, with one-time price alerts.";

export function WatchlistView() {
  const { ready, state, quotes, actions } = useApp();
  const prices = useMemo(() => quoteMap(quotes), [quotes]);
  // Every name on the list (and every alert) is priced while this screen is open, even when a large
  // portfolio fills the background refresh (F14).
  useQuoteWatch(useMemo(() => (state ? [...state.watchlist, ...state.alerts.filter((a) => a.status === "active").map((a) => a.symbol)] : []), [state]));
  const [addSymbol, setAddSymbol] = useState("");
  const [addError, setAddError] = useState("");
  const [alertFor, setAlertFor] = useState<string | null>(null);
  const { can } = usePlan();
  const alertsOn = can("priceAlerts");
  // Dec 29, 2026: "Set alert" links from the Discipline Score (?alert=NVDA) add the ticker if needed and open its alert form.
  const alertParamDone = useRef(false);
  useEffect(() => {
    if (!ready || !state || alertParamDone.current) return;
    alertParamDone.current = true;
    const wanted = normalizeSymbol(new URLSearchParams(window.location.search).get("alert") ?? "");
    if (!wanted || !isTradableSymbol(wanted)) return;
    if (!state.watchlist.includes(wanted)) {
      try {
        actions.toggleWatch(wanted);
      } catch {
        return; // watchlist full: the user can still add it by hand
      }
    }
    // Not cleared on re-render: adding the ticker above changes `state` before this fires.
    window.setTimeout(() => {
      setAlertFor(wanted);
      document.querySelector(`[aria-label="Add a price alert for ${wanted}"]`)?.scrollIntoView({ block: "center" });
    }, 50);
  }, [ready, state, actions]);

  if (!ready || !state) return <PageLoading title="Watchlist" subtitle={WATCHLIST_SUBTITLE} variant="watchlist" />;

  const active = state.alerts.filter((a) => a.status === "active");
  // Watchlist trading (Dec 28, 2026): Sell shows only for tickers held.
  const heldSymbols = new Set(state.holdings.filter((h) => h.shares > 0).map((h) => normalizeSymbol(h.symbol)));
  const triggered = state.alerts.filter((a) => a.status === "triggered").reverse();

  const add = (event: React.FormEvent) => {
    event.preventDefault();
    setAddError("");
    const symbol = normalizeSymbol(addSymbol);
    if (!isTradableSymbol(symbol)) {
      setAddError("Enter a US ticker we can price, like AAPL or BRK.B.");
      return;
    }
    if (state.watchlist.includes(symbol)) {
      setAddError(`${symbol} is already on your watchlist.`);
      return;
    }
    try {
      actions.toggleWatch(symbol);
      setAddSymbol("");
    } catch (err) {
      setAddError(err instanceof Error ? err.message : "Couldn't add that symbol.");
    }
  };

  return (
    <div className="stack gap-lg animate-in">
      <PageHeader
        title="Watchlist"
        subtitle={WATCHLIST_SUBTITLE}
        action={
          <span className="row wrap gap-sm">
            <DemoPricesBadge />
            {alertsOn ? <NotificationToggle /> : null}
          </span>
        }
      />

      {alertsOn ? <AlertsHelpPanel /> : <UpgradeCard feature="priceAlerts" title="Price alerts & push notifications" compact />}

      <Panel className="stack gap-md">
        <form className="row wrap gap-sm" onSubmit={add}>
          <SymbolSearch
            value={addSymbol}
            onChange={setAddSymbol}
            placeholder="Add a ticker, e.g. NVDA or Nvidia"
            ariaLabel="Ticker to watch"
            style={{ maxWidth: 280, flex: "1 1 200px" }}
          />
          <button type="submit" className="btn btn-primary btn-sm" disabled={!addSymbol.trim()}>
            Watch
          </button>
          {addError ? (
            <span className="form-error" role="alert">
              {addError}
            </span>
          ) : null}
        </form>

        {state.watchlist.length === 0 ? (
          <EmptyState icon={<Star size={24} />} title="Your watchlist is empty" hint="Star tickers you want to keep an eye on. They show up here with live prices and alerts." action={{ label: "Browse markets", href: "/app/markets" }} />
        ) : (
          <div className="list">
            {state.watchlist.map((symbol) => {
              const quote = prices.get(symbol);
              const change = quote?.changePercent ?? 0;
              const count = active.filter((a) => a.symbol === symbol).length;
              return (
                <div key={symbol} className="stack" style={{ gap: 0 }}>
                  <div className="list-row">
                    <span className="sym-badge">{symbol.slice(0, 4)}</span>
                    <div className="grow stack" style={{ gap: 2, minWidth: 0 }}>
                      <strong>{symbol}</strong>
                      <span className="small muted truncate">{nameForSymbol(symbol)}</span>
                    </div>
                    <Sparkline symbol={symbol} />
                    <div className="stack" style={{ alignItems: "flex-end", gap: 2, minWidth: 84 }}>
                      <strong>{quote ? formatCurrency(quote.price) : "—"}</strong>
                      <span className={`small ${change >= 0 ? "gain" : "loss"}`}>{quote ? formatPercent(change, true) : "pending"}</span>
                      {quote ? <QuoteBadge quote={quote} /> : null}
                    </div>
                    <div className="row gap-sm watch-actions">
                      <button
                        type="button"
                        className={`btn btn-sm ${alertFor === symbol ? "btn-primary" : ""}`}
                        style={{ minWidth: 104, justifyContent: "center" }}
                        onClick={() => setAlertFor(alertFor === symbol ? null : symbol)}
                        aria-expanded={alertFor === symbol}
                        aria-label={`Add a price alert for ${symbol}`}
                        data-alert-button
                      >
                        <BellPlus size={15} /> {count ? `${count} alert${count > 1 ? "s" : ""}` : "Alert"}
                        {alertsOn ? null : <LockTag feature="priceAlerts" />}
                      </button>
                      <Link href={`/app/trade?symbol=${encodeURIComponent(symbol)}&side=buy&focus=shares`} className="btn btn-sm watch-buy" aria-label={`Buy ${symbol}`}>
                        <ArrowUpRight size={15} /> Buy
                      </Link>
                      {heldSymbols.has(symbol) ? (
                        <Link href={`/app/trade?symbol=${encodeURIComponent(symbol)}&side=sell&focus=shares`} className="btn btn-sm watch-sell" aria-label={`Sell ${symbol}`}>
                          <ArrowDownLeft size={15} /> Sell
                        </Link>
                      ) : null}
                      <StarButton symbol={symbol} />
                    </div>
                  </div>
                  {alertFor === symbol ? (
                    alertsOn ? (
                      <AlertForm symbol={symbol} price={quote?.price} onDone={() => setAlertFor(null)} />
                    ) : (
                      <UpgradeCard feature="priceAlerts" compact />
                    )
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </Panel>

      <div className="grid grid-2">
        <Panel className="stack gap-sm">
          <strong className="row gap-sm">
            <BellRing size={17} /> Active alerts
          </strong>
          {active.length === 0 ? (
            <EmptyState
              icon={<BellRing size={24} />}
              title="No price alerts yet"
              hint="Get a heads-up when a stock hits your price. Tap Alert next to any ticker on your watchlist."
              action={
                state.watchlist.length
                  ? { label: "Set an alert", onClick: focusFirstAlertButton }
                  : { label: "Find a ticker", href: "/app/markets" }
              }
            />
          ) : (
            <div className="list">
              {active.map((alert) => (
                <AlertRow key={alert.id} alert={alert} price={prices.get(alert.symbol)?.price} />
              ))}
            </div>
          )}
        </Panel>
        <Panel className="stack gap-sm">
          <strong className="row gap-sm">
            <Bell size={17} /> Triggered
          </strong>
          {triggered.length === 0 ? (
            <EmptyState title="Nothing has fired yet" hint="Each alert fires once, then moves here." />
          ) : (
            <div className="list">
              {triggered.map((alert) => (
                <AlertRow key={alert.id} alert={alert} />
              ))}
            </div>
          )}
        </Panel>
      </div>

      <p className="disclaimer">
        Alerts are checked against each price update while Sentia is open in a tab (every ~15 seconds). They can&apos;t
        fire while the app is closed.
      </p>
    </div>
  );
}
