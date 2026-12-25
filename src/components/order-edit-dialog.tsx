"use client";

import { useState } from "react";
import { formatCurrency } from "@/lib/format";
import { orderCondition, orderLabel, type OrderEdit, type OrderType } from "@/lib/orders";
import type { PendingOrder } from "@/lib/types";
import { Dialog } from "./dialog";

/**
 * Edit an open limit/stop order (Dec 25, 2026): shares, trigger price and Limit ↔ Stop. The side and
 * ticker stay. `onSave` runs the same checks as placing an order and throws a readable message when
 * the change isn't allowed (shown here; nothing changes).
 */
export function EditOrderDialog({
  order,
  price,
  onSave,
  onClose,
}: {
  order: PendingOrder | null;
  price?: number;
  onSave: (edit: OrderEdit) => void;
  onClose: () => void;
}) {
  return (
    <Dialog open={order !== null} onClose={onClose} labelledBy="edit-order-title" describedBy="edit-order-desc">
      {order ? <EditOrderForm key={order.id} order={order} price={price} onSave={onSave} onClose={onClose} /> : null}
    </Dialog>
  );
}

function EditOrderForm({ order, price, onSave, onClose }: { order: PendingOrder; price?: number; onSave: (edit: OrderEdit) => void; onClose: () => void }) {
  const [type, setType] = useState<OrderType>(order.type);
  const [shares, setShares] = useState(String(order.shares));
  const [trigger, setTrigger] = useState(order.triggerPrice.toFixed(2));
  const [error, setError] = useState("");

  const sharesNum = Number(shares.replace(/,/g, ""));
  const triggerNum = Number(trigger.replace(/[$,]/g, ""));
  const valid = shares.trim() !== "" && trigger.trim() !== "" && Number.isFinite(sharesNum) && sharesNum > 0 && Number.isFinite(triggerNum) && triggerNum > 0;
  const preview = valid ? orderCondition({ side: order.side, type, triggerPrice: triggerNum }) : null;
  const cost = valid && order.side === "buy" ? sharesNum * triggerNum : null;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!valid) {
      setError("Enter a positive number of shares and a price above $0.");
      return;
    }
    try {
      onSave({ shares: sharesNum, triggerPrice: triggerNum, type });
    } catch (err) {
      setError(err instanceof Error ? err.message : "That change couldn't be saved.");
    }
  };

  return (
    <form className="stack gap-md" onSubmit={submit} noValidate>
      <h2 id="edit-order-title" style={{ fontSize: "1.25rem", margin: 0 }}>
        Edit {orderLabel(order).toLowerCase()} order · {order.symbol}
      </h2>
      <p id="edit-order-desc" className="small muted" style={{ margin: 0 }}>
        Change the shares, the price, or switch between Limit and Stop. It keeps its place in line and is checked on every price update.
        {price !== undefined ? ` ${order.symbol} is ${formatCurrency(price)} now.` : ""}
      </p>
      <div className="segmented order-edit-type" role="group" aria-label="Order type">
        {(["limit", "stop"] as const).map((t) => (
          <button key={t} type="button" className={type === t ? "active" : ""} aria-pressed={type === t} onClick={() => setType(t)}>
            {t === "limit" ? "Limit" : "Stop"}
          </button>
        ))}
      </div>
      <div className="row wrap gap-sm">
        <div className="field grow">
          <label htmlFor="edit-order-shares">Shares</label>
          <input
            id="edit-order-shares"
            className="input"
            inputMode="decimal"
            autoComplete="off"
            value={shares}
            onChange={(e) => {
              setShares(e.target.value);
              setError("");
            }}
          />
        </div>
        <div className="field grow">
          <label htmlFor="edit-order-price">{type === "limit" ? "Limit price" : "Stop price"} ($)</label>
          <input
            id="edit-order-price"
            className="input"
            inputMode="decimal"
            autoComplete="off"
            value={trigger}
            onChange={(e) => {
              setTrigger(e.target.value);
              setError("");
            }}
          />
        </div>
      </div>
      <span className="small dim" aria-live="polite">
        {preview ? `${order.side === "buy" ? "Buys" : "Sells"} when the price ${preview.replace(/^(fills|triggers) at/, "reaches")}${cost !== null ? ` · about ${formatCurrency(cost)}` : ""}.` : " "}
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
        <button type="submit" className="btn btn-primary">
          Save changes
        </button>
      </div>
    </form>
  );
}
