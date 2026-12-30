// A symbol's low–high on one market day, from the Sentia API (GET /dayrange, Dec 25, 2026). Used to
// keep an edited fill price realistic; null when the API isn't set up or has no data for that day
// (the edit then falls back to ±20% of the original price).
import { apiConfigured, apiUrl } from "./api-config";
import type { DayRange } from "./trade-edit";
import { normalizeSymbol } from "./validation";

export async function fetchDayRange(symbol: string, date: string, f: typeof fetch = fetch): Promise<DayRange | null> {
  if (!apiConfigured() || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  try {
    const res = await f(apiUrl(`/dayrange?symbol=${encodeURIComponent(normalizeSymbol(symbol))}&date=${date}`), { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return null;
    const body = (await res.json()) as { low?: unknown; high?: unknown };
    const low = Number(body.low);
    const high = Number(body.high);
    return low > 0 && high >= low && Number.isFinite(high) ? { low, high } : null;
  } catch {
    return null;
  }
}
