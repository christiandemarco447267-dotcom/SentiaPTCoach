// Stock news for the user's own stocks (Dec 29, 2026).
//
// Headlines come from the Sentia API (worker/src/news.ts → Finnhub company news; "Market today" from
// Finnhub's general news when the user holds nothing). Only headline, publisher, time, link and a short
// summary: tapping opens the publisher in a new tab. Educational only, never a recommendation.
//
// Also the pure parts of the "Is this your plan, or the news?" coaching prompt: when a trade (or a basket
// add) comes within an hour of a headline on that stock that the user opened, or that is newer than their
// last trade in it, Trade asks once — never blocking; one tap continues. The answer is kept in
// achievements.newsChecks (optional, no version bump) for the "News-driven trades" insight.
import { apiConfigured, apiUrl } from "./api-config";

export const NEWS_ATTRIBUTION = "Headlines from Finnhub and publishers. Not investment advice.";
export const NUDGE_WINDOW_MS = 60 * 60_000;
export const NEWS_CHECKS_MAX = 60;
export const NEWS_SYMBOLS_MAX = 20;

export type NewsItem = {
  id: string;
  symbol: string | null;
  headline: string;
  summary: string;
  source: string;
  url: string;
  publishedAt: string;
  et: string;
};
export type NewsAnswer = {
  items: NewsItem[];
  bySymbol: Record<string, NewsItem[]>;
  market: boolean;
  pending: string[];
  stale: string[];
  asOf: string;
  source: string;
};
export type NewsResult = { ok: true; data: NewsAnswer } | { ok: false; reason: "offline" | "error" | "off" };

// ---- which stocks ---------------------------------------------------------------------------------

/** Holdings (largest first) then the watchlist, unique, ≤ 20. */
export function newsSymbols(state: { holdings: { symbol: string; shares: number; avgCost: number }[]; watchlist: string[] } | null | undefined): string[] {
  if (!state) return [];
  const out: string[] = [];
  const held = [...state.holdings].sort((a, b) => b.shares * b.avgCost - a.shares * a.avgCost);
  for (const s of [...held.map((h) => h.symbol), ...state.watchlist]) {
    const u = s.trim().toUpperCase();
    if (u && !out.includes(u)) out.push(u);
    if (out.length >= NEWS_SYMBOLS_MAX) break;
  }
  return out;
}

// ---- API (memo per session) -----------------------------------------------------------------------

const TTL = 5 * 60_000;
const memo = new Map<string, { at: number; data: NewsAnswer }>();
const inflight = new Map<string, Promise<NewsResult>>();
/** Every headline this tab has loaded, per stock (newest list wins): the nudge reads it. */
const known = new Map<string, NewsItem[]>();

export function clearNewsMemo() {
  memo.clear();
  inflight.clear();
  known.clear();
}

export function rememberNews(data: NewsAnswer) {
  for (const [sym, items] of Object.entries(data.bySymbol)) known.set(sym, items);
}
export function knownNews(symbol: string): NewsItem[] {
  return known.get(symbol.toUpperCase()) ?? [];
}

export function newsPath(symbols: readonly string[], opts: { per?: number; limit?: number } = {}): string {
  const q = new URLSearchParams();
  if (symbols.length) q.set("symbols", symbols.slice(0, NEWS_SYMBOLS_MAX).join(","));
  if (opts.per) q.set("per", String(opts.per));
  if (opts.limit) q.set("limit", String(opts.limit));
  const s = q.toString();
  return `/news${s ? `?${s.replace(/%2C/g, ",")}` : ""}`;
}

export async function fetchNews(symbols: readonly string[], opts: { per?: number; limit?: number; fresh?: boolean } = {}, f: typeof fetch = fetch): Promise<NewsResult> {
  if (!apiConfigured()) return { ok: false, reason: "off" };
  const path = newsPath(symbols, opts);
  const hit = memo.get(path);
  if (hit && !opts.fresh && Date.now() - hit.at < TTL) return { ok: true, data: hit.data };
  if (typeof navigator !== "undefined" && navigator.onLine === false) return hit ? { ok: true, data: hit.data } : { ok: false, reason: "offline" };
  const running = inflight.get(path);
  if (running) return running;
  const p = (async (): Promise<NewsResult> => {
    try {
      const res = await f(apiUrl(path), { signal: AbortSignal.timeout(12_000) });
      if (!res.ok) return hit ? { ok: true, data: hit.data } : { ok: false, reason: "error" };
      const data = (await res.json()) as NewsAnswer;
      if (!data || !Array.isArray(data.items) || typeof data.bySymbol !== "object") return { ok: false, reason: "error" };
      // Something the server couldn't fetch yet: keep the answer briefly so the app asks again soon.
      memo.set(path, { at: data.pending.length ? Date.now() - TTL + 60_000 : Date.now(), data });
      rememberNews(data);
      return { ok: true, data };
    } catch {
      if (hit) return { ok: true, data: hit.data };
      return { ok: false, reason: typeof navigator !== "undefined" && navigator.onLine === false ? "offline" : "error" };
    } finally {
      inflight.delete(path);
    }
  })();
  inflight.set(path, p);
  return p;
}

// ---- display --------------------------------------------------------------------------------------

/** "just now", "12m ago", "2h ago", "3d ago". */
export function timeAgo(iso: string, now: number = Date.now()): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const m = Math.max(0, Math.floor((now - t) / 60_000));
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

// ---- headlines the user opened (this device) ------------------------------------------------------

const SEEN_KEY = "sentia.newsSeen.v1";
export type SeenEntry = { id: string; pub: string; at: number };
type SeenMap = Record<string, SeenEntry>;

function readSeen(): SeenMap {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(SEEN_KEY) : null;
    const v = raw ? (JSON.parse(raw) as unknown) : null;
    return v && typeof v === "object" ? (v as SeenMap) : {};
  } catch {
    return {};
  }
}

/** Remember that the user opened this headline (per stock, the newest open wins; ≤ 50 stocks). */
export function markNewsViewed(item: Pick<NewsItem, "id" | "symbol" | "publishedAt">, now: number = Date.now()) {
  if (!item.symbol) return;
  try {
    const seen = readSeen();
    seen[item.symbol] = { id: item.id, pub: item.publishedAt, at: now };
    const keys = Object.keys(seen).sort((a, b) => (seen[b]?.at ?? 0) - (seen[a]?.at ?? 0));
    const trimmed: SeenMap = {};
    for (const k of keys.slice(0, 50)) {
      const v = seen[k];
      if (v) trimmed[k] = v;
    }
    localStorage.setItem(SEEN_KEY, JSON.stringify(trimmed));
  } catch {
    // private mode: the nudge just won't know about opened headlines
  }
}
export function viewedNews(symbol: string): SeenEntry | null {
  return readSeen()[symbol.toUpperCase()] ?? null;
}

// ---- the coaching prompt --------------------------------------------------------------------------

export type NudgeInput = {
  symbol: string;
  /** Headlines known for the stock (any order). */
  items: readonly Pick<NewsItem, "id" | "headline" | "publishedAt" | "source">[];
  viewed: SeenEntry | null;
  /** When the user last bought or sold this stock (ms), if ever. */
  lastTradeAt: number | null;
  /** Defaults to the current time. */
  now?: number;
  off: boolean;
  /** Headline ids already answered this session (no second prompt for the same one). */
  answered: ReadonlySet<string>;
};
export type NudgeHit = { id: string; headline: string; source: string; minutes: number; reason: "viewed" | "new" };

/**
 * Ask "Is this your plan, or the news?" when, for this stock: the user opened a headline in the last
 * 60 minutes, or a headline came out in the last 60 minutes that is newer than their last trade in it.
 */
export function newsNudgeFor(input: NudgeInput): NudgeHit | null {
  if (input.off) return null;
  const now = input.now ?? Date.now();
  const v = input.viewed;
  if (v && now - v.at >= 0 && now - v.at < NUDGE_WINDOW_MS && !input.answered.has(v.id)) {
    const it = input.items.find((i) => i.id === v.id);
    return { id: v.id, headline: it?.headline ?? "a headline you opened", source: it?.source ?? "", minutes: Math.floor((now - v.at) / 60_000), reason: "viewed" };
  }
  let best: NudgeHit | null = null;
  for (const it of input.items) {
    const t = Date.parse(it.publishedAt);
    if (!Number.isFinite(t) || now - t < 0 || now - t >= NUDGE_WINDOW_MS) continue;
    if (input.lastTradeAt !== null && t <= input.lastTradeAt) continue;
    if (input.answered.has(it.id)) continue;
    const minutes = Math.floor((now - t) / 60_000);
    if (!best || minutes < best.minutes) best = { id: it.id, headline: it.headline, source: it.source, minutes, reason: "new" };
  }
  return best;
}

const answeredThisSession = new Set<string>();
export function nudgeAnswered(): ReadonlySet<string> {
  return answeredThisSession;
}
export function markNudgeAnswered(id: string) {
  answeredThisSession.add(id);
}
export function clearNudgeAnswered() {
  answeredThisSession.clear();
}

/** The last buy/sell of `symbol` (ms), from the activity list. */
export function lastTradeAt(transactions: readonly { type: string; symbol?: string; createdAt: string }[], symbol: string): number | null {
  const s = symbol.toUpperCase();
  let last: number | null = null;
  for (const tx of transactions) {
    if ((tx.type === "buy" || tx.type === "sell") && tx.symbol?.toUpperCase() === s) {
      const t = Date.parse(tx.createdAt);
      if (Number.isFinite(t) && (last === null || t > last)) last = t;
    }
  }
  return last;
}

// ---- answers kept for insights (achievements.newsChecks) ------------------------------------------

export type NewsCheck = { s: string; at: string; c: "plan" | "think"; k?: "basket"; m?: number };

export function withNewsCheck(list: readonly NewsCheck[] | undefined, entry: NewsCheck): NewsCheck[] {
  return [...(list ?? []), entry].slice(-NEWS_CHECKS_MAX);
}

export type NewsCheckSummary = { total: number; plan: number; think: number; symbols: string[] };

/** The last `days` days of answers: how many trades came right after news, and what the user said. */
export function newsCheckSummary(list: readonly NewsCheck[] | undefined, now: number = Date.now(), days = 30): NewsCheckSummary {
  const from = now - days * 86_400_000;
  const recent = (list ?? []).filter((c) => {
    const t = Date.parse(c.at);
    return Number.isFinite(t) && t >= from && t <= now + 60_000;
  });
  const symbols = [...new Set(recent.map((c) => c.s))];
  return { total: recent.length, plan: recent.filter((c) => c.c === "plan").length, think: recent.filter((c) => c.c === "think").length, symbols };
}
