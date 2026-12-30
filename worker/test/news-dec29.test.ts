import { beforeEach, describe, expect, it } from "vitest";
import { handle, resetFundLimiters } from "../src/index";
import { cleanNews, clearNewsCache, getNews, mergeNews, NEWS_CALL_BUDGET, parseNewsSymbols, plainText, safeUrl, type NewsItem } from "../src/news";
import { clearQuoteCache, finnhubCoolingDown } from "../src/quote";
import { ctx, FakeKV, makeEnv, PAGES } from "./helpers";

const NOW = Date.UTC(2026, 11, 29, 21, 0, 0); // Dec 29, 2026 4 PM ET
const KEY = { FINNHUB_API_KEY: "test-key" };
const sec = (minsAgo: number) => Math.floor((NOW - minsAgo * 60_000) / 1000);

const item = (over: Record<string, unknown> = {}) => ({
  category: "company",
  datetime: sec(30),
  headline: "Microsoft expands cloud deal with a big partner",
  id: 101,
  image: "https://img.example.com/a.jpg",
  related: "MSFT",
  source: "Reuters",
  summary: "Short summary of the story.",
  url: "https://www.reuters.com/a",
  ...over,
});

function newsMock(opts: { status?: number; bodies?: Record<string, unknown> } = {}) {
  const calls: string[] = [];
  const f = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (opts.status) return new Response("{}", { status: opts.status });
    const sym = /symbol=([A-Z.]+)/.exec(url)?.[1] ?? "_market";
    const body = opts.bodies?.[sym] ?? [item({ id: sym.length, headline: `${sym} headline number one here`, url: `https://news.example.com/${sym}` })];
    return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return { f, calls };
}

beforeEach(() => {
  clearNewsCache();
  clearQuoteCache();
  resetFundLimiters();
});

describe("cleaning Finnhub news (junk out)", () => {
  it("keeps headline, source, time (ET), https link and a short summary; never the image", () => {
    const [a] = cleanNews([item()], "MSFT", NOW);
    expect(a).toMatchObject({ symbol: "MSFT", headline: "Microsoft expands cloud deal with a big partner", source: "Reuters", url: "https://www.reuters.com/a", summary: "Short summary of the story." });
    expect(a?.et).toBe("Dec 29, 3:30 PM ET");
    expect(JSON.stringify(a)).not.toContain("img.example.com");
  });
  it("drops empty headlines, non-https links, missing/future/old times and duplicates", () => {
    const out = cleanNews(
      [
        item({ id: 1 }),
        item({ id: 2, headline: "   " }),
        item({ id: 3, headline: "Plain http link story here", url: "http://x.com/a" }),
        item({ id: 4, headline: "Javascript link story here", url: "javascript:alert(1)" }),
        item({ id: 5, headline: "No time on this one at all", datetime: undefined }),
        item({ id: 6, headline: "From the future, way ahead", datetime: sec(-180) }),
        item({ id: 7, headline: "Eight days old story here", datetime: sec(8 * 1440) }),
        item({ id: 8, headline: "Same link different headline", url: "https://www.reuters.com/a" }),
        item({ id: 9, headline: "MICROSOFT expands cloud deal — with a big partner!", url: "https://other.com/b" }),
        item({ id: 10, headline: "A second good story today", url: "https://other.com/c", datetime: sec(10) }),
        null,
        "junk",
      ],
      "MSFT",
      NOW,
    );
    expect(out.map((i) => i.headline)).toEqual(["A second good story today", "Microsoft expands cloud deal with a big partner"]);
  });
  it("strips tags/entities, caps summaries, falls back to the link's host for the source", () => {
    expect(plainText("<b>Hi</b> &amp; bye\u0007", 50)).toBe("Hi & bye");
    expect(plainText("a &amp;lt;b&amp;gt; c", 50)).toBe("a &lt;b&gt; c");
    expect(plainText("word ".repeat(100), 40).length).toBeLessThanOrEqual(40);
    const [a] = cleanNews([item({ source: "", summary: "x".repeat(1000) })], "MSFT", NOW);
    expect(a?.source).toBe("reuters.com");
    expect((a?.summary.length ?? 0) <= 240).toBe(true);
    expect(safeUrl("https://user:pw@x.com/")).toBeNull();
    expect(safeUrl("https://x.com/a?b=1")).toBe("https://x.com/a?b=1");
  });
  it("merges symbols newest first and shows a shared article once", () => {
    const a = cleanNews([item({ id: 1, datetime: sec(50) })], "MSFT", NOW);
    const b = cleanNews([item({ id: 1, datetime: sec(50) }), item({ id: 2, headline: "Walmart holiday sales story", url: "https://x.com/w", datetime: sec(5) })], "WMT", NOW);
    const m: NewsItem[] = mergeNews([a, b], 10);
    expect(m.map((i) => i.symbol)).toEqual(["WMT", "MSFT"]);
  });
  it("parses symbols: valid, unique, capped at 20", () => {
    expect(parseNewsSymbols(" msft,BP,,bad ticker,wmt,MSFT,brk.b")).toEqual(["MSFT", "BP", "WMT", "BRK.B"]);
    expect(parseNewsSymbols(Array.from({ length: 30 }, (_, i) => `S${i}`).join(",")).length).toBe(20);
  });
});

describe("GET /news (cache, budget, 429)", () => {
  const get = (p: string) => new Request(`https://api.example.com${p}`, { headers: { Origin: PAGES } });

  it("returns per-symbol lists and a merged list; cached 15 min in memory + KV", async () => {
    const kv = new FakeKV();
    const env = makeEnv(KEY, kv);
    const m = newsMock();
    const res = await handle(get("/news?symbols=MSFT,BP,WMT&per=3&limit=5"), env, ctx, m.f, NOW);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { items: NewsItem[]; bySymbol: Record<string, NewsItem[]>; market: boolean; source: string };
    expect(Object.keys(body.bySymbol)).toEqual(["MSFT", "BP", "WMT"]);
    expect(body.items.length).toBe(3);
    expect(body.market).toBe(false);
    expect(body.source).toBe("Finnhub");
    expect(m.calls.length).toBe(3);
    expect(m.calls[0]).toContain("/company-news?symbol=MSFT&from=2026-12-22&to=2026-12-29");
    // Same instance within 15 min: no new calls.
    await handle(get("/news?symbols=MSFT,BP,WMT"), env, ctx, m.f, NOW + 14 * 60_000);
    expect(m.calls.length).toBe(3);
    // Another instance (memory cleared) reads KV.
    clearNewsCache();
    await getNews(["MSFT"], env, m.f, NOW + 60_000);
    expect(m.calls.length).toBe(3);
    // After 15 min it refreshes.
    await getNews(["MSFT"], env, m.f, NOW + 16 * 60_000);
    expect(m.calls.length).toBe(4);
  });

  it("no symbols → Market today (general news)", async () => {
    const m = newsMock();
    const body = (await (await handle(get("/news"), makeEnv(KEY), ctx, m.f, NOW)).json()) as { market: boolean; items: NewsItem[] };
    expect(body.market).toBe(true);
    expect(m.calls[0]).toContain("/news?category=general");
    expect(body.items[0]?.symbol).toBeNull();
  });

  it("a 429 pauses every Finnhub caller; cached lists are served stale, the rest pending", async () => {
    const env = makeEnv(KEY, new FakeKV());
    await getNews(["MSFT"], env, newsMock().f, NOW);
    const later = NOW + 20 * 60_000;
    const limited = newsMock({ status: 429 });
    const ans = await getNews(["MSFT", "BP"], env, limited.f, later);
    expect(finnhubCoolingDown(later + 1000)).toBe(true);
    expect(ans.stale).toEqual(["MSFT"]);
    expect(ans.bySymbol.MSFT?.length).toBe(1);
    expect(ans.pending).toContain("BP");
    // While cooling down: no calls at all.
    const again = newsMock();
    await getNews(["WMT"], env, again.f, later + 2000);
    expect(again.calls.length).toBe(0);
  });

  it("at most NEWS_CALL_BUDGET Finnhub calls per request; the rest are pending", async () => {
    const m = newsMock();
    const syms = Array.from({ length: 12 }, (_, i) => `S${String.fromCharCode(65 + i)}`);
    const ans = await getNews(syms, makeEnv(KEY, new FakeKV()), m.f, NOW);
    expect(m.calls.length).toBe(NEWS_CALL_BUDGET);
    expect(ans.pending.length).toBe(12 - NEWS_CALL_BUDGET);
  });

  it("503 without a key; per-IP limit answers 429", async () => {
    expect((await handle(get("/news?symbols=MSFT"), makeEnv(), ctx, newsMock().f, NOW)).status).toBe(503);
    const env = makeEnv(KEY);
    let last = 200;
    for (let i = 0; i < 31; i++) last = (await handle(get("/news?symbols=MSFT"), env, ctx, newsMock().f, NOW)).status;
    expect(last).toBe(429);
  });
});
