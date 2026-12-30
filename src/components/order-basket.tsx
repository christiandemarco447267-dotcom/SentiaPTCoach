"use client";

import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Bookmark, CheckCircle2, Clock3, ShoppingBasket, Trash2, XCircle } from "lucide-react";
import { formatCurrency, formatNumber } from "@/lib/format";
import { orderLabel } from "@/lib/orders";
import { parseAmount, LIMITS } from "@/lib/validation";
import {
  BASKET_MAX_LINES,
  BASKET_NAME_MAX,
  SAVED_BASKETS_MAX,
  placementOrder,
  type LoadMode,
  type SavedBasket,
  type BasketLine,
  type BasketTotals,
  type LineEstimate,
  type LineResult,
} from "@/lib/basket";
import { Dialog } from "./dialog";
import { Panel } from "./ui";
import { SymTitle } from "./sym-name";

function lineTitle(line: BasketLine): string {
  const label = line.kind === "market" ? (line.side === "buy" ? "Buy" : "Sell") : orderLabel({ side: line.side, type: line.kind });
  return `${label} ${formatNumber(line.shares)} ${line.symbol}`;
}

function lineTerms(line: BasketLine, liveFeed: boolean): string {
  if (line.kind === "market") {
    if (line.price && liveFeed) return `market, limit ${formatCurrency(line.price)}`;
    if (line.price) return `at ${formatCurrency(line.price)}`;
    return "at the market";
  }
  return `${line.kind} ${formatCurrency(line.price ?? 0)}`;
}

/** What the panel needs for saved baskets (useBasket's result). */
export type BasketLibrary = {
  saved: SavedBasket[];
  synced: boolean;
  saveAs: (name: string) => void;
  loadSaved: (id: string, mode: LoadMode) => number;
  deleteSaved: (id: string) => void;
};

/**
 * Phones only (CSS shows it at <= 460px): a small "Basket (N) · Review" chip pinned to the bottom of the
 * screen while the basket has trades and neither the form buttons nor the basket's own Review button is
 * on screen. Tapping it opens the same review dialog (no page jump). Dec 29, 2026.
 */
export function BasketDock({ count, hidden, onReview }: { count: number; hidden?: boolean; onReview: () => void }) {
  const [offscreen, setOffscreen] = useState(false);
  useEffect(() => {
    if (count <= 0) return;
    // A passive scroll check (one rect read per frame) rather than IntersectionObserver, which missed
    // the scroll restore after a dialog closed on iOS WebKit.
    let frame = 0;
    const check = () => {
      frame = 0;
      const top = 56; // the phone top bar
      const bottom = window.innerHeight - 72; // leave room for the dock itself
      const targets = [".trade-submit-row", "[data-testid=basket-review]"]
        .map((sel) => document.querySelector(sel))
        .filter((el): el is Element => el !== null);
      const visible = targets.some((el) => {
        const r = el.getBoundingClientRect();
        return r.height > 0 && r.bottom > top && r.top < bottom;
      });
      setOffscreen(targets.length > 0 && !visible);
    };
    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(check);
    };
    check();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [count, hidden]);
  if (count <= 0 || hidden || !offscreen || typeof document === "undefined") return null;
  // Portaled into <body>: the Trade page sits in an animated (transformed) wrapper, which would pin a fixed child to it.
  return createPortal(
    <button type="button" className="basket-dock" data-testid="basket-dock" onClick={onReview} aria-label={`Basket, ${count} ${count === 1 ? "trade" : "trades"}. Review`}>
      <ShoppingBasket size={15} aria-hidden="true" /> Basket ({count}) <span aria-hidden="true">·</span> <strong>Review</strong>
    </button>,
    document.body,
  );
}

/** The basket on the Trade page: one row per trade with its live quote and estimate, quantity editing, totals, saved baskets. */
export function BasketPanel({
  library,
  lines,
  estimates,
  quotes,
  totals,
  cash,
  liveFeed,
  onShares,
  onRemove,
  onClear,
  onReview,
}: {
  library: BasketLibrary;
  lines: BasketLine[];
  estimates: LineEstimate[];
  quotes: (number | undefined)[];
  totals: BasketTotals;
  cash: number;
  liveFeed: boolean;
  onShares: (id: string, shares: number) => void;
  onRemove: (id: string) => void;
  onClear: () => void;
  onReview: () => void;
}) {
  return (
    <Panel strong className="stack gap-md basket-panel" >
      <div id="basket" className="row between wrap gap-sm" style={{ scrollMarginTop: 80 }}>
        <strong className="row gap-sm">
          <ShoppingBasket size={17} /> Basket
          <span className="pill pill-primary pill-compact" data-testid="basket-count">
            {lines.length}
          </span>
        </strong>
        <span className="small muted" data-testid="basket-where">
          Up to {BASKET_MAX_LINES} trades · {library.synced ? "synced to your account" : "saved on this device"}
        </span>
      </div>
      {lines.length ? (
        <>
          <div className="list">
            {lines.map((line, i) => (
              <BasketRow
                key={line.id}
                line={line}
                estimate={estimates[i]}
                quote={quotes[i]}
                liveFeed={liveFeed}
                onShares={(n) => onShares(line.id, n)}
                onRemove={() => onRemove(line.id)}
              />
            ))}
          </div>
          <BasketTotalsView totals={totals} cash={cash} />
          <div className="row gap-sm wrap">
            <button type="button" className="btn btn-primary grow" onClick={onReview} data-testid="basket-review">
              Review &amp; place all ({lines.length})
            </button>
            <button type="button" className="btn" onClick={onClear}>
              <Trash2 size={14} /> Clear
            </button>
          </div>
          <span className="small dim">Sells are placed first, then buys, each exactly like a single order. Play money only.</span>
        </>
      ) : (
        <span className="small muted" data-testid="basket-empty">
          Your basket is empty. Add trades above, or load a saved basket.
        </span>
      )}
      <SavedBaskets library={library} lineCount={lines.length} />
    </Panel>
  );
}

/** "Save basket" with a name, and the saved baskets with Load (replace or add) and Delete. */
function SavedBaskets({ library, lineCount }: { library: BasketLibrary; lineCount: number }) {
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const [choosing, setChoosing] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const run = (fn: () => string) => {
    try {
      setMessage({ text: fn(), error: false });
      return true;
    } catch (err) {
      setMessage({ text: err instanceof Error ? err.message : "That didn't work.", error: true });
      return false;
    }
  };
  const load = (sb: SavedBasket, mode: LoadMode) => {
    if (run(() => {
      library.loadSaved(sb.id, mode);
      return `${mode === "replace" ? "Loaded" : "Added"} “${sb.name}” (${sb.lines.length} ${sb.lines.length === 1 ? "trade" : "trades"}). Market trades use the live price when you place them.`;
    })) setChoosing(null);
  };
  return (
    <div className="stack basket-saved" style={{ gap: 8 }} data-testid="basket-saved">
      {lineCount && !naming ? (
        <button
          type="button"
          className="btn btn-sm"
          style={{ alignSelf: "flex-start" }}
          onClick={() => {
            setNaming(true);
            setMessage(null);
          }}
          data-testid="basket-save"
        >
          <Bookmark size={14} /> Save basket
        </button>
      ) : null}
      {naming ? (
        <form
          className="row gap-sm wrap"
          onSubmit={(e) => {
            e.preventDefault();
            const clean = name.trim();
            if (run(() => {
              library.saveAs(clean);
              return `Saved “${clean}”.${library.synced ? " It's on every device you sign in to." : ""}`;
            })) {
              setNaming(false);
              setName("");
            }
          }}
        >
          <label htmlFor="basket-name" className="sr-only">
            Basket name
          </label>
          <input
            id="basket-name"
            className="input input-sm grow"
            placeholder="Name, e.g. Weekly tech buys"
            maxLength={BASKET_NAME_MAX}
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoFocus
            data-testid="basket-name"
          />
          <button type="submit" className="btn btn-sm btn-primary" disabled={!name.trim()} data-testid="basket-save-confirm">
            Save
          </button>
          <button type="button" className="btn btn-sm" onClick={() => setNaming(false)}>
            Cancel
          </button>
        </form>
      ) : null}
      {message ? (
        <span className={`small ${message.error ? "loss" : "muted"}`} role={message.error ? "alert" : "status"} data-testid="basket-saved-msg">
          {message.text}
        </span>
      ) : null}
      {library.saved.length ? (
        <>
          <span className="small muted">
            Saved baskets ({library.saved.length} of {SAVED_BASKETS_MAX})
          </span>
          <div className="list">
            {library.saved.map((sb) => (
              <div key={sb.id} className="list-row basket-saved-row" data-testid="basket-saved-row" data-name={sb.name}>
                <div className="grow stack" style={{ gap: 2, minWidth: 0 }}>
                  <strong className="truncate">{sb.name}</strong>
                  <span className="small dim truncate">
                    {sb.lines.length} {sb.lines.length === 1 ? "trade" : "trades"} · {sb.lines.map((l) => `${l.side === "buy" ? "Buy" : "Sell"} ${formatNumber(l.shares)} ${l.symbol}`).join(", ")}
                  </span>
                  {choosing === sb.id ? (
                    <span className="row gap-sm wrap small" role="group" aria-label={`Load ${sb.name}`}>
                      <span className="muted">Your basket has trades:</span>
                      <button type="button" className="btn btn-sm btn-primary" onClick={() => load(sb, "replace")} data-testid="basket-load-replace">
                        Replace
                      </button>
                      <button type="button" className="btn btn-sm" onClick={() => load(sb, "append")} data-testid="basket-load-append">
                        Add to it
                      </button>
                      <button type="button" className="btn btn-sm" onClick={() => setChoosing(null)}>
                        Cancel
                      </button>
                    </span>
                  ) : null}
                  {confirmDelete === sb.id ? (
                    <span className="row gap-sm wrap small" role="group" aria-label={`Delete ${sb.name}`}>
                      <span className="muted">Delete this saved basket?</span>
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        onClick={() => {
                          library.deleteSaved(sb.id);
                          setConfirmDelete(null);
                          setMessage({ text: `Deleted “${sb.name}”.`, error: false });
                        }}
                        data-testid="basket-delete-confirm"
                      >
                        Delete
                      </button>
                      <button type="button" className="btn btn-sm" onClick={() => setConfirmDelete(null)}>
                        Keep
                      </button>
                    </span>
                  ) : null}
                </div>
                <span className="row gap-sm" style={{ flexShrink: 0 }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      setConfirmDelete(null);
                      setMessage(null);
                      if (lineCount) setChoosing(sb.id);
                      else load(sb, "replace");
                    }}
                    aria-label={`Load ${sb.name}`}
                    data-testid="basket-load"
                  >
                    Load
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-icon"
                    onClick={() => {
                      setChoosing(null);
                      setConfirmDelete(sb.id);
                    }}
                    aria-label={`Delete ${sb.name}`}
                    title="Delete"
                    data-testid="basket-delete"
                  >
                    <Trash2 size={14} />
                  </button>
                </span>
              </div>
            ))}
          </div>
        </>
      ) : null}
    </div>
  );
}

function BasketRow({
  line,
  estimate,
  quote,
  liveFeed,
  onShares,
  onRemove,
}: {
  line: BasketLine;
  estimate: LineEstimate | undefined;
  quote: number | undefined;
  liveFeed: boolean;
  onShares: (n: number) => void;
  onRemove: () => void;
}) {
  const [qty, setQty] = useState(String(line.shares));
  const parsed = parseAmount(qty);
  const bad = parsed === null || parsed <= 0 || parsed > LIMITS.maxShares;
  return (
    <div className="list-row basket-row" data-testid="basket-line">
      <span className={`sym-badge ${line.side === "sell" ? "basket-sell" : ""}`} style={{ textTransform: "capitalize", fontSize: 11 }}>
        {line.side}
      </span>
      <div className="grow stack" style={{ gap: 2, minWidth: 0 }}>
        <div className="row between gap-sm">
          <SymTitle symbol={line.symbol} />
          <span>
            {estimate?.amount != null ? (
              <>
                {line.side === "buy" ? "−" : "+"}
                {formatCurrency(estimate.amount)}
              </>
            ) : (
              <span className="muted small">No price yet</span>
            )}
          </span>
        </div>
        <span className="small dim">
          {line.kind === "market" ? "Market" : orderLabel({ side: line.side, type: line.kind })} · {lineTerms(line, liveFeed)}
          {quote !== undefined ? ` · now ${formatCurrency(quote)}` : ""}
          {line.plan ? " · plan saved" : ""}
        </span>
        <span className="row gap-sm small">
          <label htmlFor={`bq-${line.id}`} className="muted">
            Shares
          </label>
          <input
            id={`bq-${line.id}`}
            className="input input-sm basket-qty"
            inputMode="decimal"
            value={qty}
            aria-invalid={bad || undefined}
            onChange={(e) => {
              setQty(e.target.value);
              const n = parseAmount(e.target.value);
              if (n !== null && n > 0 && n <= LIMITS.maxShares) onShares(n);
            }}
          />
          <button type="button" className="btn btn-sm btn-icon" onClick={onRemove} aria-label={`Remove ${lineTitle(line)} from basket`} title="Remove">
            <XCircle size={14} />
          </button>
        </span>
        {bad ? <span className="small loss">Enter a positive number of shares.</span> : null}
      </div>
    </div>
  );
}

function BasketTotalsView({ totals, cash }: { totals: BasketTotals; cash: number }) {
  return (
    <div className="stack basket-totals" style={{ gap: 4 }}>
      <div className="row between small">
        <span className="muted">Est. total buys</span>
        <strong data-testid="basket-buys">{formatCurrency(totals.buys)}</strong>
      </div>
      <div className="row between small">
        <span className="muted">Est. total sells</span>
        <strong>{formatCurrency(totals.sells)}</strong>
      </div>
      <div className="row between small">
        <span className="muted">Cash now → after</span>
        <strong className={totals.cashAfter < 0 ? "loss" : ""}>
          {formatCurrency(cash)} → {formatCurrency(totals.cashAfter)}
        </strong>
      </div>
      {totals.unpriced ? (
        <span className="small dim">
          {totals.unpriced === 1 ? "1 trade has" : `${totals.unpriced} trades have`} no price yet and {totals.unpriced === 1 ? "is" : "are"} left out of the totals; checked again when placed.
        </span>
      ) : null}
      <span className="small dim">Estimates include Realistic mode costs when it&apos;s on. Limit and stop orders are counted at their price.</span>
    </div>
  );
}

/** One confirmation for the whole basket, then the per-line results. */
export function BasketReviewDialog({
  open,
  lines,
  estimates,
  totals,
  cash,
  liveFeed,
  blocked,
  results,
  discipline,
  onPlace,
  onClose,
}: {
  open: boolean;
  lines: BasketLine[];
  estimates: LineEstimate[];
  totals: BasketTotals;
  cash: number;
  liveFeed: boolean;
  /** Why "Place all" is blocked (e.g. not enough cash), or null. */
  blocked: string | null;
  results: LineResult[] | null;
  /** Dec 29, 2026: the live Discipline Score preview for the whole basket. */
  discipline?: ReactNode;
  onPlace: () => void;
  onClose: () => void;
}) {
  const byId = new Map(lines.map((l, i) => [l.id, estimates[i]]));
  const ordered = placementOrder(lines);
  return (
    <Dialog open={open} onClose={onClose} labelledBy="basket-title" describedBy="basket-desc" className="basket-dialog">
      {results ? (
        <>
          <div className="stack" style={{ gap: 2 }}>
            <span className="eyebrow">Basket placed</span>
            <h2 id="basket-title" style={{ fontSize: "1.3rem" }}>
              {resultHeadline(results)}
            </h2>
          </div>
          <p id="basket-desc" className="small muted" style={{ margin: 0 }}>
            {results.some((r) => r.status === "failed") ? "Failed trades stay in your basket so you can fix and place them again." : "Your basket is empty again."}
          </p>
          <div className="list" data-testid="basket-results">
            {results.map((r) => (
              <div key={r.line.id} className="list-row" data-testid="basket-result" data-status={r.status}>
                <span className={`pill ${r.status === "filled" ? "pill-accent" : r.status === "pending" ? "pill-primary" : "pill-loss"}`} style={{ minWidth: 86, justifyContent: "center" }}>
                  {r.status === "filled" ? <CheckCircle2 size={13} /> : r.status === "pending" ? <Clock3 size={13} /> : <XCircle size={13} />}{" "}
                  {r.status === "filled" ? "Filled" : r.status === "pending" ? "Pending" : "Failed"}
                </span>
                <div className="grow stack" style={{ gap: 2, minWidth: 0 }}>
                  <strong>{lineTitle(r.line)}</strong>
                  <span className={`small ${r.status === "failed" ? "loss" : "dim"}`}>{r.detail}</span>
                </div>
              </div>
            ))}
          </div>
          <button type="button" className="btn btn-primary btn-block" onClick={onClose} data-autofocus>
            Done
          </button>
        </>
      ) : (
        <>
          <div className="stack" style={{ gap: 2 }}>
            <span className="eyebrow">Review basket</span>
            <h2 id="basket-title" style={{ fontSize: "1.3rem" }}>
              Place {lines.length} {lines.length === 1 ? "order" : "orders"}?
            </h2>
          </div>
          <p id="basket-desc" className="small muted" style={{ margin: 0 }}>
            Placed in this order: sells first, then buys. Each one is checked and filled exactly like a single order, so prices can move a little from these estimates.
          </p>
          <div className="list" data-testid="basket-review-list">
            {ordered.map((line, i) => {
              const est = byId.get(line.id);
              return (
                <div key={line.id} className="list-row">
                  <span className="sym-badge" style={{ fontSize: 11 }}>
                    {i + 1}
                  </span>
                  <div className="grow stack" style={{ gap: 2, minWidth: 0 }}>
                    <div className="row between gap-sm">
                      <strong>{lineTitle(line)}</strong>
                      <span>
                        {est?.amount != null ? `${line.side === "buy" ? "−" : "+"}${formatCurrency(est.amount)}` : <span className="muted small">No price yet</span>}
                      </span>
                    </div>
                    <span className="small dim">
                      {line.kind === "market" ? "Market" : orderLabel({ side: line.side, type: line.kind })} · {lineTerms(line, liveFeed)}
                      {est?.price != null && line.kind === "market" ? ` · est. ${formatCurrency(est.price)}/share` : ""}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
          <BasketTotalsView totals={totals} cash={cash} />
          {discipline}
          {blocked ? (
            <span className="form-error" role="alert" data-testid="basket-blocked">
              {blocked}
            </span>
          ) : null}
          <div className="row gap-sm">
            <button type="button" className="btn grow" onClick={onClose}>
              Back
            </button>
            <button type="button" className="btn btn-primary grow" onClick={onPlace} disabled={Boolean(blocked)} data-testid="basket-place" data-autofocus>
              Place {lines.length} {lines.length === 1 ? "order" : "orders"}
            </button>
          </div>
        </>
      )}
    </Dialog>
  );
}

function resultHeadline(results: LineResult[]): string {
  const n = (s: LineResult["status"]) => results.filter((r) => r.status === s).length;
  const parts: string[] = [];
  if (n("filled")) parts.push(`${n("filled")} filled`);
  if (n("pending")) parts.push(`${n("pending")} pending`);
  if (n("failed")) parts.push(`${n("failed")} failed`);
  return parts.join(" · ") || "Nothing placed";
}
