import { beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { clearSearchCache, fallbackQueries, searchSymbols, SEARCH_KV_TTL_S } from "../src/search";
import { clearQuoteCache } from "../src/quote";
import { FakeKV, jsonRes, makeEnv, mockFetch } from "./helpers";

const fh = (rows: { s: string; d: string; t?: string }[]) => jsonRes({ result: rows.map((r) => ({ symbol: r.s, displaySymbol: r.s, description: r.d, type: r.t ?? "Common Stock" })) });

describe("search by company name (Dec 29, 2026)", () => {
  beforeEach(() => {
    clearSearchCache();
    clearQuoteCache();
  });

  it("worker aliases file matches the app's", () => {
    const a = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "src", "symbol-aliases.ts"), "utf8");
    const b = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "lib", "symbol-aliases.ts"), "utf8");
    expect(a).toBe(b);
  });

  it("tries coca-cola spellings when the plain query finds nothing", async () => {
    expect(fallbackQueries("coca cola")).toEqual(["coca-cola", "cocacola"]);
    const { f, calls } = mockFetch([
      ["q=coca%20cola", () => fh([])],
      ["q=coca-cola", () => fh([{ s: "KO", d: "COCA-COLA CO" }, { s: "CCEP", d: "COCA-COLA EUROPACIFIC", t: "ADR" }])],
    ]);
    const r = await searchSymbols("coca cola", makeEnv({ FINNHUB_API_KEY: "k" }), f, 1_000);
    expect(r?.[0]).toEqual({ symbol: "KO", name: "COCA-COLA CO" });
    expect(r?.find((x) => x.symbol === "CCEP")?.tag).toBe("ADR");
    expect(calls.filter((c) => c.url.includes("finnhub")).length).toBe(2);
  });

  it("offers alias tickers first (BP oil, google, facebook)", async () => {
    const { f } = mockFetch([["finnhub.io/api/v1/search", () => fh([])]]);
    const env = makeEnv({ FINNHUB_API_KEY: "k" });
    expect((await searchSymbols("BP oil", env, f, 1))?.map((x) => x.symbol)).toEqual(["BP"]);
    expect((await searchSymbols("google", env, f, 2))?.map((x) => x.symbol)).toEqual(["GOOGL", "GOOG"]);
    expect((await searchSymbols("Facebook", env, f, 3))?.map((x) => x.symbol)).toEqual(["META"]);
  });

  it("caches finished searches in KV for a day; a 429 is not cached", async () => {
    const kv = new FakeKV();
    const env = makeEnv({ FINNHUB_API_KEY: "k" }, kv);
    const limited = mockFetch([["finnhub", () => new Response("", { status: 429 })]]);
    const r1 = await searchSymbols("nvidia", env, limited.f, 10);
    expect(r1).toEqual(["NVDA"].map((s) => ({ symbol: s, name: s })));
    expect(kv.store.size).toBe(0);
    clearSearchCache();
    clearQuoteCache();
    const ok = mockFetch([["finnhub", () => fh([{ s: "NVDA", d: "NVIDIA CORP" }])]]);
    await searchSymbols("nvidia", env, ok.f, 200_000);
    expect([...kv.store.keys()]).toEqual(["search:v2:nvidia"]);
    expect(SEARCH_KV_TTL_S).toBe(86_400);
    clearSearchCache(); // memory gone, KV still answers without Finnhub
    const none = mockFetch([]);
    expect((await searchSymbols("NVIDIA", env, none.f, 300_000))?.[0]?.symbol).toBe("NVDA");
    expect(none.calls.length).toBe(0);
  });
});
