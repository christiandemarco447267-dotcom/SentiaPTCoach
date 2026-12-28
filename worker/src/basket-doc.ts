// The order basket as it is saved (Dec 28, 2026): the current basket plus up to LIMITS.savedBasketsMax
// named baskets, stamped with when it last changed. Compiled into both builds, like limits.ts: the app
// reads and writes it on the device (src/lib/basket.ts) and the Worker checks the copy that rides in an
// account save's `extras.basket` (account-state.ts), so both sides agree on what a valid basket is.
//
// Rules:
// - A line is a normal ticket: a saved-data ticker, buy / sell, market / limit / stop, 0 < shares ≤ maxShares,
//   an optional price 0 < price ≤ maxPrice (required for limit / stop), an optional mood word and (buys only)
//   the pre-trade plan. Anything else is dropped line by line, never the whole basket.
// - At most LIMITS.basketMaxLines lines in the basket and in each saved basket; at most
//   LIMITS.savedBasketsMax saved baskets, each with a 1–LIMITS.basketNameMax character name and ≥ 1 line.
// - A record over BASKET_MAX_BYTES (UTF-8 JSON) isn't kept at all.
// - Between two copies (two devices, the device and the account) the one with the newer `updatedAt` wins
//   whole: the basket and the saved baskets travel together.
// - A save that carries no basket leaves the account's basket as it is (an older app version doesn't wipe it).
//
// Pure, imports only limits.ts.
import { BASKET_MAX_BYTES, LIMITS, SYMBOL_REGEX } from "./limits";

export type BasketLineData = {
  id: string;
  symbol: string;
  side: "buy" | "sell";
  kind: "market" | "limit" | "stop";
  shares: number;
  price?: number;
  mood?: string;
  plan?: { why: string; exit: string; risk: number };
  addedAt: string;
};

export type SavedBasketData<L extends BasketLineData = BasketLineData> = { id: string; name: string; savedAt: string; lines: L[] };

export type BasketDocData<L extends BasketLineData = BasketLineData> = {
  v: 2;
  /** When the basket or the saved baskets last changed (ms since 1970); 0 = never (an old device-only basket). */
  updatedAt: number;
  lines: L[];
  saved: SavedBasketData<L>[];
};

const str = (v: unknown, max: number): string | null => (typeof v === "string" && v ? v.slice(0, max) : null);

/** One line, or null when it isn't a valid ticket. */
export function cleanBasketLine(item: unknown, index = 0): BasketLineData | null {
  if (!item || typeof item !== "object" || Array.isArray(item)) return null;
  const o = item as Record<string, unknown>;
  const symbol = typeof o.symbol === "string" ? o.symbol.trim().toUpperCase() : "";
  if (!SYMBOL_REGEX.test(symbol)) return null;
  if (o.side !== "buy" && o.side !== "sell") return null;
  if (o.kind !== "market" && o.kind !== "limit" && o.kind !== "stop") return null;
  if (typeof o.shares !== "number" || !Number.isFinite(o.shares) || o.shares <= 0 || o.shares > LIMITS.maxShares) return null;
  const price = typeof o.price === "number" && Number.isFinite(o.price) && o.price > 0 && o.price <= LIMITS.maxPrice ? o.price : undefined;
  if (o.kind !== "market" && price === undefined) return null;
  const line: BasketLineData = {
    id: str(o.id, 40) ?? `b${index}-${symbol}`,
    symbol,
    side: o.side,
    kind: o.kind,
    shares: o.shares,
    addedAt: str(o.addedAt, 40) ?? new Date(0).toISOString(),
  };
  if (price !== undefined) line.price = price;
  if (typeof o.mood === "string" && /^[a-z]{1,20}$/.test(o.mood)) line.mood = o.mood;
  if (o.side === "buy" && o.plan && typeof o.plan === "object") {
    const p = o.plan as Record<string, unknown>;
    if (typeof p.why === "string" && typeof p.exit === "string" && typeof p.risk === "number" && Number.isFinite(p.risk) && p.risk >= 0 && p.risk <= LIMITS.maxMoney) {
      line.plan = { why: p.why.slice(0, LIMITS.planTextMax), exit: p.exit.slice(0, LIMITS.planTextMax), risk: p.risk };
    }
  }
  return line;
}

export function cleanBasketLines(raw: unknown): BasketLineData[] {
  if (!Array.isArray(raw)) return [];
  const out: BasketLineData[] = [];
  for (const item of raw) {
    if (out.length >= LIMITS.basketMaxLines) break;
    const line = cleanBasketLine(item, out.length);
    if (line) out.push(line);
  }
  return out;
}

/** A saved basket's name as kept: spaces squeezed, control characters removed, cut to the limit. */
export function cleanBasketName(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw.replace(/[\u0000-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim().slice(0, LIMITS.basketNameMax).trim();
}

function utf8Length(text: string): number {
  if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(text).byteLength;
  return text.length * 3;
}

/**
 * The basket record as kept, or null when there is none or it can't be read / is too large. Accepts the
 * first version's plain array of lines (device-only, Dec 28 morning) as a basket with updatedAt 0.
 */
export function cleanBasketDoc(raw: unknown): BasketDocData | null {
  if (Array.isArray(raw)) return { v: 2, updatedAt: 0, lines: cleanBasketLines(raw), saved: [] };
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const updatedAt = typeof o.updatedAt === "number" && Number.isFinite(o.updatedAt) && o.updatedAt >= 0 ? Math.floor(o.updatedAt) : 0;
  const saved: SavedBasketData[] = [];
  const names = new Set<string>();
  if (Array.isArray(o.saved)) {
    for (const s of o.saved) {
      if (saved.length >= LIMITS.savedBasketsMax) break;
      if (!s || typeof s !== "object" || Array.isArray(s)) continue;
      const r = s as Record<string, unknown>;
      const name = cleanBasketName(r.name);
      const lines = cleanBasketLines(r.lines);
      if (!name || !lines.length || names.has(name.toLowerCase())) continue;
      names.add(name.toLowerCase());
      saved.push({ id: str(r.id, 40) ?? `s${saved.length}`, name, savedAt: str(r.savedAt, 40) ?? new Date(0).toISOString(), lines });
    }
  }
  const doc: BasketDocData = { v: 2, updatedAt, lines: cleanBasketLines(o.lines), saved };
  if (utf8Length(JSON.stringify(doc)) > BASKET_MAX_BYTES) return null;
  return doc;
}

/** The copy that wins between two: the newer `updatedAt`; on a tie, `a` (the one already held). */
export function newerBasketDoc<T extends { updatedAt: number }>(a: T | null | undefined, b: T | null | undefined): T | null {
  if (!a) return b ?? null;
  if (!b) return a;
  return b.updatedAt > a.updatedAt ? b : a;
}
