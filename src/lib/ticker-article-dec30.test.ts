import { test } from "node:test";
import assert from "node:assert/strict";
import { tickerArticle } from "./ticker-article";

test("tickers read letter by letter get the right article", () => {
  assert.equal(tickerArticle("MSFT"), "an");
  assert.equal(tickerArticle("AAPL"), "an");
  assert.equal(tickerArticle("NVDA"), "an");
  assert.equal(tickerArticle("SPY"), "an");
  assert.equal(tickerArticle("F"), "an");
  assert.equal(tickerArticle("WMT"), "a");
  assert.equal(tickerArticle("TSLA"), "a");
  assert.equal(tickerArticle("GOOGL"), "a");
  assert.equal(tickerArticle("ucar"), "a");
  assert.equal(tickerArticle(""), "a");
});
