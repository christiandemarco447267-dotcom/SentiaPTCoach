// F25 (Dec 23, 2026 assessment, part 2): backup, delayed or saved prices never look like a healthy feed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { feedHealth, fetchLiveQuotes, parseQuoteResponse, quoteBadge, worsePrimary } from "./live-quotes";
import { probeSentiaCoachApi } from "./api-config";
import type { Quote } from "./types";

const NOW = Date.parse("2026-10-28T18:00:00.000Z"); // Wed 2 PM ET, market open
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const q = (symbol: string, over: Partial<Quote> = {}): Quote => ({ symbol, price: 100, previousClose: 99, change: 1, changePercent: 1.01, source: "live", asOf: ago(1), provider: "finnhub", ...over });
const live = (quotes: Quote[], extra: object = {}) => ({ status: "open", feed: "live" as const, session: "open" as const, quotes, ...extra });

test("F25: all fresh main-source prices are healthy", () => {
  const h = feedHealth(live([q("SPY"), q("AAPL")], { primary: "ok" }), NOW);
  assert.equal(h.level, "healthy");
  assert.equal(h.label, "Real price · play money · market open");
});

test("F25: backup-source prices say so, with their age", () => {
  const quotes = [q("SPY", { provider: "yahoo", source: "delayed", asOf: ago(14) }), q("AAPL", { provider: "yahoo", source: "delayed", asOf: ago(3) })];
  const h = feedHealth(live(quotes, { primary: "down" }), NOW);
  assert.equal(h.level, "backup");
  assert.match(h.label, /^Backup prices · up to 14 min old · market open$/);
  // Even from an older price service that doesn't report `primary`, all-backup prices are flagged.
  assert.equal(feedHealth(live(quotes), NOW).level, "backup");
});

test("F25: a mix, or a main-source price older than 20 minutes in the session, is 'delayed'", () => {
  assert.equal(feedHealth(live([q("SPY"), q("AAPL", { provider: "yahoo", source: "delayed" })], { primary: "partial" }), NOW).level, "delayed");
  const stale = feedHealth(live([q("SPY"), q("AAPL", { asOf: ago(45), source: "delayed" })]), NOW);
  assert.equal(stale.level, "delayed");
  assert.match(stale.label, /up to 45 min old/);
  // Outside the session an old close is normal, not a fault.
  const closed = feedHealth({ status: "closed", feed: "live", session: "closed", quotes: [q("SPY", { asOf: ago(600) })], primary: "ok" }, NOW);
  assert.equal(closed.level, "healthy");
  assert.equal(closed.label, "Real price · play money · market closed");
});

test("F25: prices saved on this device are labelled saved, not live", () => {
  const h = feedHealth(live([q("SPY", { source: "delayed", asOf: ago(30) })], { cached: true }), NOW);
  assert.equal(h.level, "saved");
  assert.match(h.label, /^Saved prices · 30 min old · market open$/);
});

test("F25: loading, demo and error keep their own labels", () => {
  assert.equal(feedHealth({ status: "loading", quotes: [] }, NOW).level, "loading");
  assert.equal(feedHealth({ status: "demo", feed: "demo", quotes: [] }, NOW).level, "demo");
  assert.equal(feedHealth({ status: "error", quotes: [] }, NOW).label, "Market unavailable");
});

test("F25: the price service's main-source status is read and combined across groups", async () => {
  const ts = ago(1);
  const body = (primary: string) => ({ quotes: [{ symbol: "AAPL", price: 1, previousClose: 1, timestamp: ts, source: "finnhub" }], marketState: "open", asOf: ts, primary });
  assert.equal(parseQuoteResponse(body("down"), ["AAPL"])?.primary, "down");
  assert.equal(parseQuoteResponse(body("weird"), ["AAPL"])?.primary, undefined);
  assert.equal(worsePrimary("ok", "down"), "partial");
  assert.equal(worsePrimary("ok", "ok"), "ok");
  assert.equal(worsePrimary(undefined, "partial"), "partial");
  await probeSentiaCoachApi((async () => new Response(JSON.stringify({ ok: true }), { status: 200 })) as typeof fetch);
  const symbols = Array.from({ length: 30 }, (_, i) => `A${String.fromCharCode(65 + Math.floor(i / 26))}${String.fromCharCode(65 + (i % 26))}`);
  let call = 0;
  const fetchImpl = (async (url: string) => {
    call += 1;
    const asked = new URL(url).searchParams.get("symbols")!.split(",");
    return new Response(JSON.stringify({ quotes: asked.map((s) => ({ symbol: s, price: 1, previousClose: 1, timestamp: ts, source: call === 1 ? "finnhub" : "yahoo", delayed: call !== 1 })), marketState: "open", asOf: ts, primary: call === 1 ? "ok" : "down" }), { status: 200 });
  }) as unknown as typeof fetch;
  const snap = await fetchLiveQuotes(symbols, { fetchImpl });
  assert.equal(snap.primary, "partial");
});

test("F25: a backup-source price's badge names the backup source", () => {
  assert.match(quoteBadge(q("AAPL", { provider: "yahoo", source: "delayed" })).detail, /backup source \(Yahoo Finance\)/);
  assert.match(quoteBadge(q("AAPL")).detail, /via Finnhub/);
});
