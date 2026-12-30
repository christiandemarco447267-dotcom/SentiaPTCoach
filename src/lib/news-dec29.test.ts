// Dec 29, 2026: stock news (Home card, Trade, Compare) and the "Is this your plan, or the news?" prompt.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { allFaqEntries } from "./faq";
import { bestFaq } from "./support-faq";
import {
  lastTradeAt,
  NEWS_ATTRIBUTION,
  newsCheckSummary,
  newsNudgeFor,
  newsPath,
  newsSymbols,
  NUDGE_WINDOW_MS,
  timeAgo,
  withNewsCheck,
  type NudgeInput,
} from "./news";
import { createInitialState, parseStoredState, recordNewsCheck, serializeState, setNewsNudgeOff } from "./storage";

const NOW = Date.UTC(2026, 11, 29, 21, 0, 0);
const iso = (minsAgo: number) => new Date(NOW - minsAgo * 60_000).toISOString();
const base = (over: Partial<NudgeInput> = {}): NudgeInput => ({
  symbol: "MSFT",
  items: [{ id: "MSFT:1", headline: "Microsoft news headline", source: "Reuters", publishedAt: iso(20) }],
  viewed: null,
  lastTradeAt: null,
  now: NOW,
  off: false,
  answered: new Set(),
  ...over,
});

test("nudge: a headline in the last 60 min that's newer than the last trade", () => {
  const hit = newsNudgeFor(base());
  assert.deepEqual(hit, { id: "MSFT:1", headline: "Microsoft news headline", source: "Reuters", minutes: 20, reason: "new" });
  // Older than 60 min → nothing; exactly 60 min → nothing (window is < 60).
  assert.equal(newsNudgeFor(base({ items: [{ id: "a", headline: "h", source: "s", publishedAt: iso(61) }] })), null);
  assert.equal(newsNudgeFor(base({ items: [{ id: "a", headline: "h", source: "s", publishedAt: new Date(NOW - NUDGE_WINDOW_MS).toISOString() }] })), null);
  // Traded after the headline came out → no prompt; traded before it → prompt.
  assert.equal(newsNudgeFor(base({ lastTradeAt: NOW - 5 * 60_000 })), null);
  assert.ok(newsNudgeFor(base({ lastTradeAt: NOW - 30 * 60_000 })));
  // Future-dated item ignored; the freshest of several wins.
  assert.equal(newsNudgeFor(base({ items: [{ id: "f", headline: "h", source: "s", publishedAt: iso(-5) }] })), null);
  const two = newsNudgeFor(base({ items: [{ id: "x", headline: "old", source: "s", publishedAt: iso(50) }, { id: "y", headline: "new", source: "s", publishedAt: iso(3) }] }));
  assert.equal(two?.id, "y");
});

test("nudge: a headline the user opened in the last hour (even an old one, even after a trade)", () => {
  const viewed = { id: "MSFT:9", pub: iso(600), at: NOW - 10 * 60_000 };
  const hit = newsNudgeFor(base({ items: [], viewed, lastTradeAt: NOW - 1000 }));
  assert.equal(hit?.reason, "viewed");
  assert.equal(hit?.minutes, 10);
  assert.equal(newsNudgeFor(base({ items: [], viewed: { ...viewed, at: NOW - 61 * 60_000 } })), null);
});

test("nudge: off switch and once per headline", () => {
  assert.equal(newsNudgeFor(base({ off: true })), null);
  assert.equal(newsNudgeFor(base({ answered: new Set(["MSFT:1"]) })), null);
});

test("lastTradeAt: buys/sells of that stock only", () => {
  const txs = [
    { type: "buy", symbol: "MSFT", createdAt: iso(100) },
    { type: "deposit", createdAt: iso(1) },
    { type: "sell", symbol: "msft", createdAt: iso(40) },
    { type: "buy", symbol: "BP", createdAt: iso(2) },
  ];
  assert.equal(lastTradeAt(txs, "MSFT"), NOW - 40 * 60_000);
  assert.equal(lastTradeAt(txs, "WMT"), null);
});

test("timeAgo, symbols and the request path", () => {
  assert.equal(timeAgo(iso(0.2), NOW), "just now");
  assert.equal(timeAgo(iso(12), NOW), "12m ago");
  assert.equal(timeAgo(iso(125), NOW), "2h ago");
  assert.equal(timeAgo(iso(3 * 1440 + 5), NOW), "3d ago");
  assert.equal(timeAgo("bad", NOW), "");
  const st = { holdings: [{ symbol: "BP", shares: 10, avgCost: 30 }, { symbol: "MSFT", shares: 2, avgCost: 400 }], watchlist: ["WMT", "msft"] };
  assert.deepEqual(newsSymbols(st), ["MSFT", "BP", "WMT"]);
  assert.deepEqual(newsSymbols(null), []);
  assert.equal(newsPath(["MSFT", "BP"], { per: 3, limit: 5 }), "/news?symbols=MSFT,BP&per=3&limit=5");
  assert.equal(newsPath([]), "/news");
});

test("answers are kept (max 60) and survive a save/load without a version bump", () => {
  let st = createInitialState();
  st = recordNewsCheck(st, { s: "MSFT", at: iso(5), c: "plan", m: 20 });
  st = recordNewsCheck(st, { s: "BP", at: iso(4), c: "think", k: "basket", m: 3 });
  st = setNewsNudgeOff(st, true);
  const back = parseStoredState(serializeState(st));
  assert.ok(back);
  assert.equal(back.achievements.newsChecks?.length, 2);
  assert.equal(back.achievements.newsNudgeOff, true);
  assert.equal(setNewsNudgeOff(back, false).achievements.newsNudgeOff, undefined);
  const many = Array.from({ length: 70 }).reduce<ReturnType<typeof withNewsCheck>>((l, _, i) => withNewsCheck(l, { s: "X", at: iso(i), c: "plan" }), []);
  assert.equal(many.length, 60);
  const sum = newsCheckSummary(back.achievements.newsChecks, NOW);
  assert.deepEqual(sum, { total: 2, plan: 1, think: 1, symbols: ["MSFT", "BP"] });
  assert.equal(newsCheckSummary([{ s: "X", at: iso(31 * 1440), c: "plan" }], NOW).total, 0);
});

test("attribution line + FAQ (site and help chat) cover news", () => {
  assert.equal(NEWS_ATTRIBUTION, "Headlines from Finnhub and publishers. Not investment advice.");
  const ids = allFaqEntries().map((e) => e.id);
  assert.ok(ids.includes("stock-news") && ids.includes("news-check"));
  const support = JSON.parse(readFileSync("worker/src/support-faq.json", "utf8")) as { faqs: { id: string }[] };
  assert.ok(support.faqs.some((f) => f.id === "stock-news") && support.faqs.some((f) => f.id === "news-check"));
  assert.equal(bestFaq("where do the stock headlines come from")?.faq.id, "stock-news");
  assert.equal(bestFaq("why did it ask is this your plan or the news")?.faq.id, "news-check");
  for (const f of ["src/components/news-card.tsx", "src/components/stock-news.tsx"]) assert.match(readFileSync(f, "utf8"), /NEWS_ATTRIBUTION/);
  const list = readFileSync("src/components/news-list.tsx", "utf8");
  assert.match(list, /target="_blank"/);
  assert.match(list, /rel="noopener noreferrer"/);
  assert.doesNotMatch(list, /<img/);
});
