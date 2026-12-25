"use client";

import { useEffect, useState } from "react";
import { fetchDayRange } from "@/lib/day-range";
import { formatCurrency, formatDate, formatNumber } from "@/lib/format";
import { editPriceBounds, originalPrice, tradeMarketDate, type DayRange, type TradeEditInput } from "@/lib/trade-edit";
import type { AppState, Transaction } from "@/lib/types";
import { LIMITS } from "@/lib/validation";
import { Dialog } from "./dialog";

/**
 * Correct a filled buy/sell (Dec 25, 2026): shares and fill price. The date can't change. The price
 * must sit in that day's low–high (fetched from the Sentia API) or, without that data, within ±20%
 * of the original. `onSave` recomputes the ledger and throws a readable message when it can't.
 */
export function TradeEditDialog({
  tx,
  state,
  onSave,
  onClose,
}: {
  tx: Transaction | null;
  state: AppState;
  onSave: (input: TradeEditInput, dayRange: DayRange | null) => void;
  onClose: () => void;
}) {
  return (
    <Dialog open={tx !== null} onClose={onClose} labelledBy="edit-trade-title" describedBy="edit-trade-desc">
      {tx ? <TradeEditForm key={tx.id} tx={tx} state={state} onSave={onSave} onClose={onClose} /> : null}
    </Dialog>
  );
}

function TradeEditForm({ tx, state, onSave, onClose }: { tx: Transaction; state: AppState; onSave: (input: TradeEditInput, dayRange: DayRange | null) => void; onClose: () => void }) {
  const [shares, setShares] = useState(String(tx.shares ?? ""));
  const [price, setPrice] = useState((tx.price ?? 0).toFixed(2));
  const [range, setRange] = useState<DayRange | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    void fetchDayRange(tx.symbol ?? "", tradeMarketDate(tx.createdAt)).then((r) => {
      if (!live) return;
      setRange(r);
      setLoading(false);
    });
    return () => {
      live = false;
    };
  }, [tx.symbol, tx.createdAt]);

  const bounds = editPriceBounds(state, tx, range);
  const sharesNum = Number(shares.replace(/,/g, ""));
  const priceNum = Number(price.replace(/[$,]/g, ""));
  const valid = shares.trim() !== "" && price.trim() !== "" && Number.isFinite(sharesNum) && sharesNum > 0 && Number.isFinite(priceNum) && priceNum > 0;
  const verb = tx.type === "buy" ? "Bought" : "Sold";

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    if (!valid) {
      setError("Enter a positive number of shares and a fill price above $0.");
      return;
    }
    try {
      onSave({ shares: sharesNum, price: priceNum }, range);
    } catch (err) {
      setError(err instanceof Error ? err.message : "That edit couldn't be saved.");
    }
  };

  return (
    <form className="stack gap-md" onSubmit={submit} noValidate>
      <h2 id="edit-trade-title" style={{ fontSize: "1.25rem", margin: 0 }}>
        Edit {tx.type === "buy" ? "buy" : "sale"} · {tx.symbol}
      </h2>
      <p id="edit-trade-desc" className="small muted" style={{ margin: 0 }}>
        {verb} {formatNumber(tx.shares ?? 0)} @ {formatCurrency(tx.price ?? 0)} on {formatDate(tx.createdAt)}. Fix the shares or the fill price and Sentia recomputes your cash,
        positions, realized P/L and performance from this trade on. The date can&apos;t be changed. The original values stay on the trade.
      </p>
      <div className="row wrap gap-sm">
        <div className="field grow">
          <label htmlFor="edit-trade-shares">Shares</label>
          <input id="edit-trade-shares" className="input" inputMode="decimal" autoComplete="off" value={shares} onChange={(e) => {
              setShares(e.target.value);
              setError("");
            }} />
        </div>
        <div className="field grow">
          <label htmlFor="edit-trade-price">Fill price ($)</label>
          <input id="edit-trade-price" className="input" inputMode="decimal" autoComplete="off" value={price} onChange={(e) => {
              setPrice(e.target.value);
              setError("");
            }} />
        </div>
      </div>
      <span className="small dim" aria-live="polite">
        {loading
          ? "Checking that day's prices…"
          : bounds.source === "day-range"
            ? `Allowed fill price: ${formatCurrency(bounds.low)} to ${formatCurrency(bounds.high)} (${tx.symbol}'s low and high that day).`
            : `Price data for that day isn't available, so the fill price can move at most ${Math.round(LIMITS.tradeEditBand * 100)}% from the original ${formatCurrency(originalPrice(tx))}: ${formatCurrency(bounds.low)} to ${formatCurrency(bounds.high)}.`}
      </span>
      {error ? (
        <span className="form-error" role="alert">
          {error}
        </span>
      ) : null}
      <div className="row between wrap gap-sm banner-actions">
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="btn btn-primary" disabled={loading}>
          Save and recompute
        </button>
      </div>
    </form>
  );
}
