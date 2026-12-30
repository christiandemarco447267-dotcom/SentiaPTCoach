// Dec 29, 2026 bug scan (worker): ticker search shares the Finnhub 429 back-off and never 500s on a timeout.
import { beforeEach, describe, expect, it } from "vitest";
import { clearSearchCache, searchSymbols } from "../src/search";
import { clearQuoteCache, finnhubCoolingDown } from "../src/quote";
import { makeEnv } from "./helpers";

const NOW = Date.UTC(2026, 11, 29, 20, 0, 0);
const env = makeEnv({ FINNHUB_API_KEY: "test-key" });

describe("search: Finnhub 429 + timeouts", () => {
  beforeEach(() => {
    clearSearchCache();
    clearQuoteCache();
  });

  // Dec 29 (#search): "apple" is now a common-name alias (AAPL is offered even during a 429), so use a non-alias word.
  it("a 429 from search pauses every Finnhub caller for a minute and answers no results", async () => {
    const f = (async () => new Response("", { status: 429 })) as unknown as typeof fetch;
    expect(await searchSymbols("zebrafish", env, f, NOW)).toEqual([]);
    expect(finnhubCoolingDown(NOW + 1000)).toBe(true);
    expect(finnhubCoolingDown(NOW + 61_000)).toBe(false);
  });

  it("a timeout or a bad body answers no results instead of throwing", async () => {
    const slow = (async () => {
      throw Object.assign(new Error("t"), { name: "TimeoutError" });
    }) as unknown as typeof fetch;
    expect(await searchSymbols("zebrafish", env, slow, NOW)).toEqual([]);
    const junk = (async () => new Response("<html>", { status: 200 })) as unknown as typeof fetch;
    expect(await searchSymbols("micro", env, junk, NOW)).toEqual([]);
  });
});
