// Search by company name and ticker (Dec 29, 2026): ranking, aliases, worker copy in sync, Find stocks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { searchSymbols } from "./symbols";
import { aliasSymbols, normalizeQuery, shortCompanyName, tickerForm } from "./symbol-aliases";

const top = (q: string, n = 1) => searchSymbols(q, 8).slice(0, n).map((e) => e.symbol);

test("worker/src/symbol-aliases.ts is an exact copy", () => {
  assert.equal(readFileSync("worker/src/symbol-aliases.ts", "utf8"), readFileSync("src/lib/symbol-aliases.ts", "utf8"));
});

test("normalize + ticker forms", () => {
  assert.equal(normalizeQuery("The Coca-Cola Company"), "coca cola");
  assert.equal(normalizeQuery("AT&T Inc."), "at and t");
  assert.equal(tickerForm("brk b"), "BRK.B");
  assert.equal(tickerForm("BRK-B"), "BRK.B");
  assert.equal(tickerForm("goog"), "GOOG");
});

test("aliases: common names reach the ticker", () => {
  assert.deepEqual(aliasSymbols("BP oil"), ["BP"]);
  assert.deepEqual(aliasSymbols("google"), ["GOOGL", "GOOG"]);
  assert.deepEqual(aliasSymbols("FACEBOOK"), ["META"]);
  assert.deepEqual(aliasSymbols("coca cola"), ["KO"]);
  assert.deepEqual(aliasSymbols("Coca-Cola stock"), ["KO"]);
  assert.deepEqual(aliasSymbols("zzzz"), []);
});

test("ranking: exact ticker > alias > ticker prefix > name prefix > word > contains", () => {
  assert.deepEqual(top("bp"), ["BP"]);
  assert.deepEqual(top("BP oil"), ["BP"]);
  assert.deepEqual(top("coca cola"), ["KO"]);
  assert.deepEqual(top("nvidia"), ["NVDA"]);
  assert.deepEqual(top("goog", 2), ["GOOG", "GOOGL"]);
  assert.deepEqual(top("google", 2), ["GOOGL", "GOOG"]);
  assert.deepEqual(top("facebook"), ["META"]);
  assert.deepEqual(top("brk b"), ["BRK.B"]);
  assert.deepEqual(top("west pharma"), ["WST"]);
  // "T" is AT&T exactly, ahead of TSLA etc.
  assert.equal(top("t")[0], "T");
  const bp = searchSymbols("bp", 8)[0];
  assert.equal(bp?.tag, "ADR");
});

test("short company names", () => {
  assert.equal(shortCompanyName("West Pharmaceutical Services, Inc."), "West Pharmaceutical Services");
  assert.equal(shortCompanyName("Apple Inc."), "Apple");
  assert.equal(shortCompanyName("BP p.l.c."), "BP");
  assert.equal(shortCompanyName("NVIDIA Corporation"), "NVIDIA");
});
