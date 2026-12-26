// Trade activity paging (Dec 25, 2026): the Trade page lists the whole ledger, newest first,
// a page at a time ("Show more"), so every eligible filled trade can be edited — not just the
// 8 most recent. Pure; unit-tested.
import type { Transaction } from "./types";

/** Rows shown before "Show more" is pressed. */
export const ACTIVITY_FIRST_PAGE = 8;
/** Rows each "Show more" adds. */
export const ACTIVITY_PAGE_STEP = 25;

export type ActivityPage<T> = { rows: T[]; total: number; remaining: number; nextStep: number };

/** The newest `shown` entries of the ledger (newest first) and how many are still hidden. */
export function activityPage<T extends Pick<Transaction, "id">>(transactions: readonly T[], shown: number): ActivityPage<T> {
  const total = transactions.length;
  const count = Math.max(0, Math.min(total, Math.floor(Number.isFinite(shown) ? shown : ACTIVITY_FIRST_PAGE)));
  const rows = transactions.slice(total - count).reverse();
  const remaining = total - rows.length;
  return { rows, total, remaining, nextStep: Math.min(ACTIVITY_PAGE_STEP, remaining) };
}

/** How many rows to show so a given trade (e.g. the one being edited) is on screen. */
export function shownToInclude(transactions: readonly Pick<Transaction, "id">[], txId: string, shown: number): number {
  const i = transactions.findIndex((t) => t.id === txId);
  if (i < 0) return shown;
  const fromNewest = transactions.length - i; // 1 = newest
  return Math.max(shown, fromNewest);
}
