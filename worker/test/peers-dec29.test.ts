// Peers clean-up (Dec 29, 2026): Finnhub's peer list can hold tickers that show nothing (unknown to the
// data source, no market value) or foreign listings. Those are dropped and the list is filled from
// same-industry stocks in Sentia's curated list, closest in market value first, so 2–3 real peers show.
import { beforeEach, describe, expect, it } from "vitest";
import { cleanPeers, getPeers, industryFill, newBudget, tradablePeer, usListedSymbol, type UniverseRow } from "../src/fundamentals";
import { FakeKV, jsonRes, makeEnv, mockFetch } from "./helpers";
import { KEY, metricBody, MSFT_METRIC, MSFT_PROFILE, NOW, resetAll } from "./fundamentals-fixtures";

beforeEach(resetAll);

const sym = (url: string) => new URL(url).searchParams.get("symbol") ?? "";
const uni = (symbol: string, industry: string, marketCap: number | null): UniverseRow => ({
  symbol,
  name: `${symbol} Inc`,
  industry,
  marketCap,
  dividendYield: null,
  return13w: null,
  return52w: null,
  returnYtd: null,
  asOf: "2026-12-29",
  fetchedAt: new Date(NOW).toISOString(),
});
const UNIVERSE = {
  rows: {
    ORCL: uni("ORCL", "Technology", 370e9),
    CRM: uni("CRM", "Technology", 250e9),
    NVDA: uni("NVDA", "Technology", 4.5e12),
    IBM: uni("IBM", "Technology", null), // no market value: never used as a fill
    JPM: uni("JPM", "Banking", 800e9),
    SPY: uni("SPY", "Technology", 600e9), // a fund, not a curated stock
  },
};

function mock(peers: unknown) {
  return mockFetch([
    ["finnhub.io/api/v1/stock/peers", () => jsonRes(peers)],
    ["finnhub.io/api/v1/stock/metric", (url) => jsonRes(sym(url) === "MSFT" ? MSFT_METRIC : metricBody({ netProfitMarginTTM: 20 }))],
    [
      "finnhub.io/api/v1/stock/profile2",
      (url) => {
        const s = sym(url);
        if (s === "MSFT") return jsonRes(MSFT_PROFILE);
        if (s === "GONE") return jsonRes({}); // unknown to the source
        if (s === "NOCAP") return jsonRes({ name: "Nocap Holdings", finnhubIndustry: "Technology" }); // no market value
        return jsonRes({ name: `${s} Corp`, finnhubIndustry: "Technology", country: "US", marketCapitalization: 400_000 });
      },
    ],
  ]);
}

describe("peers: only real, US-listed, priced companies", () => {
  it("symbol filter keeps share classes, drops foreign listings", () => {
    for (const s of ["MSFT", "BRK.B", "BF-B", "GOOGL"]) expect(usListedSymbol(s)).toBe(true);
    for (const s of ["SHOP.TO", "BMW.DE", "VOD.L", "bad ticker", "0700.HK"]) expect(usListedSymbol(s)).toBe(false);
    expect(cleanPeers("MSFT", ["MSFT", "SHOP.TO", "PANW", "BRK.B"], 6)).toEqual(["PANW", "BRK.B"]);
  });

  it("tradable = known name and a market value", () => {
    expect(tradablePeer({ name: "Palo Alto Networks", marketCap: 4e11 })).toBe(true);
    expect(tradablePeer({ name: "Nocap", marketCap: null })).toBe(false);
    expect(tradablePeer({ name: null, marketCap: 1e9 })).toBe(false);
    expect(tradablePeer(null)).toBe(false);
  });

  it("industry fill: same industry, curated stocks only, closest market value first", () => {
    const rows = Object.values(UNIVERSE.rows);
    expect(industryFill({ symbol: "MSFT", industry: "Technology", marketCap: 3.4e12 }, rows, [], 3)).toEqual(["NVDA", "ORCL", "CRM"]);
    expect(industryFill({ symbol: "MSFT", industry: "Technology", marketCap: 3.4e12 }, rows, ["NVDA"], 1)).toEqual(["ORCL"]);
    expect(industryFill({ symbol: "MSFT", industry: null, marketCap: 3.4e12 }, rows, [], 3)).toEqual([]);
  });

  it("drops unknown / unpriced / foreign peers and fills from the curated list to 3", async () => {
    const kv = new FakeKV();
    await kv.put("fund:universe:v1", JSON.stringify(UNIVERSE));
    const env = makeEnv(KEY, kv);
    const m = mock(["MSFT", "GONE", "SHOP.TO", "PANW", "NOCAP"]);
    const out = await getPeers("MSFT", env, m.f, NOW, newBudget());
    expect(out?.peers).toEqual(["PANW", "NVDA", "ORCL"]);
    // cached as a checked list
    expect(JSON.parse(kv.store.get("fund:peers:v2:MSFT") ?? "{}").peers).toEqual(["PANW", "NVDA", "ORCL"]);
  });

  it("a full list of good peers needs no fill and keeps Finnhub's order", async () => {
    const env = makeEnv(KEY, new FakeKV());
    const out = await getPeers("MSFT", env, mock(["ORCL", "PANW", "CRWD", "NOW"]).f, NOW, newBudget());
    expect(out?.peers).toEqual(["ORCL", "PANW", "CRWD", "NOW"]);
  });

  it("out of call budget: remaining peers pass unchecked and the list is not cached", async () => {
    const kv = new FakeKV();
    const env = makeEnv(KEY, kv);
    const out = await getPeers("MSFT", env, mock(["ORCL", "PANW", "CRWD"]).f, NOW, newBudget(3));
    expect(out?.peers).toEqual(["ORCL", "PANW", "CRWD"]);
    expect(kv.store.has("fund:peers:v2:MSFT")).toBe(false);
  });
});
