// Stock splits for the app's positions (Dec 23, 2026, F38).
//
//   GET /splits?symbols=AAPL,NVDA   → { splits: [{ symbol, date, ratio, label }] }   (last ~2 years)
//
// Quotes arrive split-adjusted, so without this a 2-for-1 split halves a position's value and looks
// like a loss. The app applies each split once to the shares it held on that date (ledger-core.ts
// applySplit: more shares, same total cost, no cash moves). Source: Yahoo's chart API split events,
// cached per symbol for 12 hours in this Worker instance.

import { MemoryRateLimiter } from "./ratelimit";
import { SYMBOL_REGEX } from "./limits";

export type SplitEvent = { symbol: string; date: string; ratio: number; label: string };

const SPLIT_SYMBOL_RE = SYMBOL_REGEX;
export const SPLIT_SYMBOLS_MAX = 25;
const CACHE_MS = 12 * 3_600_000;
const cache = new Map<string, { at: number; events: SplitEvent[] }>();
const limiter = new MemoryRateLimiter(20, 60_000);

export function resetSplitCache() {
  cache.clear();
  (limiter as unknown as { hits: Map<string, unknown> }).hits.clear();
}

export function parseSplitSymbols(raw: string | null): string[] | { error: string } {
  const list = [...new Set((raw ?? "").split(",").map((s) => s.trim().toUpperCase()).filter(Boolean))];
  if (!list.length) return { error: "Add at least one symbol." };
  if (list.length > SPLIT_SYMBOLS_MAX) return { error: `At most ${SPLIT_SYMBOLS_MAX} symbols.` };
  if (list.some((s) => !SPLIT_SYMBOL_RE.test(s))) return { error: "Invalid symbol." };
  return list;
}

/** Yahoo chart JSON → split events (ratio = new shares per old share). */
export function parseYahooSplits(symbol: string, body: unknown): SplitEvent[] {
  const result = (body as { chart?: { result?: { events?: { splits?: Record<string, unknown> } }[] } } | null)?.chart?.result?.[0];
  const splits = result?.events?.splits;
  if (!splits || typeof splits !== "object") return [];
  const out: SplitEvent[] = [];
  for (const raw of Object.values(splits)) {
    const e = raw as { date?: unknown; numerator?: unknown; denominator?: unknown; splitRatio?: unknown };
    const num = Number(e.numerator);
    const den = Number(e.denominator);
    const date = Number(e.date);
    if (!(num > 0) || !(den > 0) || !(date > 0) || num === den) continue;
    const ratio = num / den;
    if (ratio > 1000 || ratio < 0.001) continue;
    out.push({ symbol, date: new Date(date * 1000).toISOString(), ratio: Math.round(ratio * 1e6) / 1e6, label: `${num}-for-${den}` });
  }
  return out.sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
}

async function splitsFor(symbol: string, f: typeof fetch, now: number): Promise<SplitEvent[] | null> {
  const hit = cache.get(symbol);
  if (hit && now - hit.at < CACHE_MS) return hit.events;
  try {
    const res = await f(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=2y&events=split`, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; SentiaPilot/1.0)", Accept: "application/json" },
    });
    if (res.status === 404) {
      cache.set(symbol, { at: now, events: [] });
      return [];
    }
    if (!res.ok) return null;
    const events = parseYahooSplits(symbol, await res.json());
    cache.set(symbol, { at: now, events });
    return events;
  } catch {
    return null;
  }
}

/** GET /splits handler. `missing` lists symbols the source couldn't answer for (the app asks again later). */
export async function handleSplitsRoute(url: URL, ip: string, f: typeof fetch, now: number): Promise<{ status: number; body: Record<string, unknown> }> {
  if (!limiter.check(ip, now).ok) return { status: 429, body: { error: "Too many requests." } };
  const parsed = parseSplitSymbols(url.searchParams.get("symbols"));
  if (!Array.isArray(parsed)) return { status: 400, body: parsed };
  const results = await Promise.all(parsed.map(async (s) => ({ s, events: await splitsFor(s, f, now) })));
  return {
    status: 200,
    body: { splits: results.flatMap((r) => r.events ?? []), missing: results.filter((r) => r.events === null).map((r) => r.s) },
  };
}
