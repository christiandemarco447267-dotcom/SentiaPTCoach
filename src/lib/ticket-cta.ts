/**
 * Trade form buttons when an order basket is waiting (Dec 29, 2026).
 *
 * After Add to basket the form clears its quantity. Tapping the primary button then used to run the
 * single-order checks and show "Enter a positive number of shares", which read as "the basket checkout
 * failed". Now, while the basket has trades and the quantity box is empty (or 0), the primary button
 * becomes "Review basket (N)" and opens the basket review; typing a quantity turns it back into Buy / Sell.
 */
import { parseAmount } from "./validation";

/** True when the quantity box (shares or $ amount) is blank or exactly zero ("0", "0.00", "$0"). */
export function qtyBlank(raw: string): boolean {
  if (typeof raw !== "string" || raw.trim() === "") return true;
  return parseAmount(raw) === 0;
}

export type TicketCta =
  | { kind: "order" }
  | { kind: "review"; count: number; label: string };

/** What the primary button does: place the typed order, or open the basket review. */
export function ticketCta(input: { basketCount: number; qty: string }): TicketCta {
  const count = Math.max(0, Math.floor(input.basketCount || 0));
  if (count > 0 && qtyBlank(input.qty)) return { kind: "review", count, label: `Review basket (${count})` };
  return { kind: "order" };
}

/** Whether Add to basket can be pressed: a quantity is typed and the basket has room. */
export function canAddToBasket(input: { basketCount: number; qty: string; max: number }): boolean {
  return !qtyBlank(input.qty) && input.basketCount < input.max;
}

/** The small hint under the buttons when the basket is waiting and the quantity is empty. */
export function addAnotherHint(input: { basketCount: number; qty: string; sizeBy: "shares" | "dollars"; max: number }): string | null {
  if (input.basketCount <= 0 || !qtyBlank(input.qty)) return null;
  if (input.basketCount >= input.max) return `The basket is full (${input.max} trades). Review it to place them.`;
  return input.sizeBy === "dollars" ? "Enter an amount to add another trade." : "Enter shares to add another trade.";
}

/** Confirmation after a line goes into the basket, e.g. "Added GOOGL ×5 to basket (1 of 10)." */
export function addedNotice(input: { symbol: string; side: "buy" | "sell"; shares: string; count: number; max: number; plan?: boolean }): string {
  const what = input.side === "sell" ? `${input.symbol} ×${input.shares} (sell)` : `${input.symbol} ×${input.shares}`;
  return `Added ${what} to basket${input.plan ? " with your plan" : ""} (${input.count} of ${input.max}).`;
}
