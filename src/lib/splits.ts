// Stock splits (Dec 23, 2026, F38). Quotes arrive split-adjusted, so a 2-for-1 split halves the
// price; without a matching share adjustment two $100 shares would show as two $50 shares (a fake
// $100 loss). The Worker's /splits lists recent splits; each one is applied once, to the shares
// held on its date, as a "split" activity entry (more shares, same total cost, no cash moves).
// The entry's id comes from the symbol and date, so two devices applying the same split agree and
// the account's trade log keeps one.

import { apiConfigured, apiUrl } from "./api-config";
import { applySplit } from "./ledger";
import { commit, nowIso, pushTransaction } from "./storage";
import type { AppState, Holding, Transaction } from "./types";
import { normalizeSymbol } from "./validation";

export type SplitEvent = { symbol: string; date: string; ratio: number; label: string };

/** Check for splits at most this often per device. */
export const SPLIT_CHECK_MS = 12 * 3_600_000;
export const SPLIT_CHECK_KEY = "sentia.splits.checkedAt";

/** A stable UUID (v5-style layout) from text: the same split always gets the same entry id. */
export function stableUuid(text: string): string {
  const words: number[] = [];
  for (let seed = 0; seed < 4; seed += 1) {
    let h = 0x811c9dc5 ^ seed;
    for (let i = 0; i < text.length; i += 1) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    words.push(h >>> 0);
  }
  const hex = words.map((w) => w.toString(16).padStart(8, "0")).join("");
  const v = `${hex.slice(0, 12)}5${hex.slice(13, 16)}${((parseInt(hex[16] ?? "0", 16) & 0x3) | 0x8).toString(16)}${hex.slice(17, 32)}`;
  return `${v.slice(0, 8)}-${v.slice(8, 12)}-${v.slice(12, 16)}-${v.slice(16, 20)}-${v.slice(20, 32)}`;
}

export const splitTxId = (e: Pick<SplitEvent, "symbol" | "date">) => stableUuid(`split:${normalizeSymbol(e.symbol)}:${e.date.slice(0, 10)}`);

const ms = (iso: string) => Date.parse(iso);

/** Shares of `holding` that were already held when the split took effect (later buys came in post-split). */
export function sharesHeldAt(state: AppState, holding: Holding, at: number): number {
  if (ms(holding.createdAt) >= at) return 0;
  let after = 0;
  for (const tx of state.transactions) {
    if (normalizeSymbol(tx.symbol ?? "") !== normalizeSymbol(holding.symbol) || ms(tx.createdAt) < at) continue;
    if (tx.type === "buy") after += tx.shares ?? 0;
    else if (tx.type === "sell") after -= tx.shares ?? 0;
  }
  return Math.max(0, Math.min(holding.shares, holding.shares - after));
}

/** Apply every split not applied yet. Returns the same state when there is nothing to do. */
export function applySplitEvents(state: AppState, events: SplitEvent[], now: string = nowIso()): { state: AppState; applied: SplitEvent[] } {
  const seen = new Set([...state.transactions, ...state.history.journal].map((t) => t.id));
  let next = state;
  const applied: SplitEvent[] = [];
  for (const e of [...events].sort((a, b) => ms(a.date) - ms(b.date))) {
    const id = splitTxId(e);
    if (seen.has(id) || !(e.ratio > 0) || e.ratio === 1) continue;
    const holding = next.holdings.find((h) => normalizeSymbol(h.symbol) === normalizeSymbol(e.symbol));
    if (!holding) continue;
    const shares = sharesHeldAt(next, holding, ms(e.date));
    if (!(shares > 0)) continue;
    const r = applySplit<Holding>(next.cash, next.holdings, { symbol: e.symbol, shares, ratio: e.ratio }, now);
    if (!r.ok) continue;
    const tx: Transaction = {
      id,
      type: "split",
      symbol: normalizeSymbol(e.symbol),
      shares,
      ratio: e.ratio,
      amount: 0,
      cashAfter: next.cash,
      note: `${e.label} stock split on ${e.date.slice(0, 10)}`.slice(0, 200),
      createdAt: now,
    };
    next = { ...next, holdings: r.holdings, transactions: pushTransaction(next.transactions, tx) };
    seen.add(id);
    applied.push(e);
  }
  return applied.length ? { state: commit(next), applied } : { state, applied };
}

/** Ask the Worker for recent splits of these symbols (null when it can't be reached). */
export async function fetchSplits(symbols: string[], f: typeof fetch = fetch): Promise<SplitEvent[] | null> {
  if (!apiConfigured() || !symbols.length) return [];
  const out: SplitEvent[] = [];
  for (let i = 0; i < symbols.length; i += 25) {
    const batch = symbols.slice(i, i + 25).map(normalizeSymbol).filter((s) => /^[A-Z][A-Z.-]{0,11}$/.test(s));
    if (!batch.length) continue;
    try {
      const res = await f(apiUrl(`/splits?symbols=${encodeURIComponent(batch.join(","))}`), { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) return null;
      const body = (await res.json()) as { splits?: unknown };
      if (Array.isArray(body.splits)) {
        for (const raw of body.splits) {
          const e = raw as Partial<SplitEvent>;
          if (typeof e.symbol === "string" && typeof e.date === "string" && !Number.isNaN(ms(e.date)) && typeof e.ratio === "number" && Number.isFinite(e.ratio)) {
            out.push({ symbol: e.symbol, date: e.date, ratio: e.ratio, label: typeof e.label === "string" ? e.label.slice(0, 20) : `${e.ratio}-for-1` });
          }
        }
      }
    } catch {
      return null;
    }
  }
  return out;
}

/** Is a split check due on this device? (at most every SPLIT_CHECK_MS) */
export function splitCheckDue(now: number = Date.now(), storage: Pick<Storage, "getItem"> | null = safeLocal()): boolean {
  try {
    const at = Number(storage?.getItem(SPLIT_CHECK_KEY) ?? 0);
    return !(at > 0 && now - at < SPLIT_CHECK_MS && at <= now);
  } catch {
    return true;
  }
}

export function markSplitCheck(now: number = Date.now(), storage: Pick<Storage, "setItem"> | null = safeLocal()): void {
  try {
    storage?.setItem(SPLIT_CHECK_KEY, String(now));
  } catch {
    // ignore: the check just runs again next time
  }
}

function safeLocal(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}
