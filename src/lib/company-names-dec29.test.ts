// Company names under tickers (Dec 29, 2026): one source (curated + saved API names), ticker-only fallback.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { companyName, nameLine, rememberNames, resetNameCache, shortName, unknownNames } from "./company-names";

test("curated names, short form, ticker-only fallback", () => {
  assert.equal(companyName("WST"), "West Pharmaceutical Services, Inc.");
  assert.equal(shortName("WST"), "West Pharmaceutical Services");
  assert.deepEqual(nameLine("WST", "4 shares"), { text: "West Pharmaceutical Services · 4 shares", label: "West Pharmaceutical Services, Inc., 4 shares" });
  assert.equal(companyName("ZZZQ"), null);
  assert.deepEqual(nameLine("ZZZQ", "1 share"), { text: "1 share", label: "1 share" });
  assert.deepEqual(unknownNames(["WST", "ZZZQ", "zzzq"]), ["ZZZQ"]);
});

test("names the API returned are remembered (never over curated ones)", () => {
  resetNameCache();
  assert.equal(rememberNames([{ symbol: "ZZZQ", name: "Zed Corp" }, { symbol: "AAPL", name: "WRONG" }]), true);
  assert.equal(companyName("ZZZQ"), "Zed Corp");
  assert.notEqual(companyName("AAPL"), "WRONG");
});

test("every ticker list uses the shared badge (no 4-letter cut) and names", () => {
  for (const f of ["dashboard-home", "portfolio-view", "watchlist-view", "markets-view", "stock-explorer", "time-machine-view", "thesis-view"]) {
    const src = readFileSync(`src/components/${f}.tsx`, "utf8");
    assert.ok(!/symbol\.slice\(0, 4\)/.test(src), `${f} still cuts tickers to 4 letters`);
    assert.ok(src.includes("<SymBadge"), `${f} uses SymBadge`);
  }
  for (const f of ["dashboard-home", "portfolio-view", "watchlist-view", "markets-view", "trade-view", "order-basket"]) {
    assert.ok(/<Sym(Name|Title)\b/.test(readFileSync(`src/components/${f}.tsx`, "utf8")), `${f} shows company names`);
  }
  const css = readFileSync("src/app/globals.css", "utf8");
  assert.ok(/\.sym-badge\[data-len="5"\]/.test(css) && /\.sym-name\s*\{[^}]*text-overflow: ellipsis/.test(css));
});
