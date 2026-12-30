// Shared fakes for the Dec 29, 2026 fundamentals / Compare Coach tests (not a test file itself).
import { resetFundLimiters } from "../src/index";
import { clearFundamentalsCache } from "../src/fundamentals";
import { clearQuoteCache } from "../src/quote";
import { jsonRes, mockFetch } from "./helpers";

export const NOW = Date.UTC(2026, 11, 29, 21, 0, 0); // Dec 29, 2026 4 PM ET
export const KEY = { FINNHUB_API_KEY: "test-key" };

export const metricBody = (m: Record<string, number>) => ({
  metric: m,
  series: { quarterly: { netMargin: [{ period: "2026-09-30", v: 0.39 }] } },
  symbol: "X",
});
export const MSFT_METRIC = metricBody({
  revenueGrowthTTMYoy: 17.91,
  netProfitMarginTTM: 41.17,
  peTTM: 24.1445,
  "totalDebt/totalEquityQuarterly": 0.2263,
  "52WeekPriceReturnDaily": -4.9169,
  "13WeekPriceReturnDaily": -10.1594,
  yearToDatePriceReturnDaily: -4.1127,
  currentDividendYieldTTM: 0.785,
  marketCapitalization: 3443749.18,
});
export const MSFT_PROFILE = { name: "Microsoft Corporation", finnhubIndustry: "Technology", country: "US", marketCapitalization: 3443749.180991, logo: "https://static2.finnhub.io/x/MSFT.png" };

export function finnhubMock(overrides: { status?: number } = {}) {
  return mockFetch([
    ["finnhub.io/api/v1/stock/metric", (url) => (overrides.status ? new Response("", { status: overrides.status }) : jsonRes(url.includes("MSFT") ? MSFT_METRIC : metricBody({ revenueGrowthTTMYoy: 12.5, netProfitMarginTTM: 30.1, peTTM: -5, "52WeekPriceReturnDaily": 20.2 }))) ],
    ["finnhub.io/api/v1/stock/profile2", (url) => jsonRes(url.includes("MSFT") ? MSFT_PROFILE : url.includes("ZZZZ") ? {} : { name: "Alphabet Inc", finnhubIndustry: "Media", marketCapitalization: 3800000 })],
    ["finnhub.io/api/v1/stock/recommendation", () => jsonRes([{ symbol: "MSFT", period: "2026-11-01", strongBuy: 22, buy: 40, hold: 3, sell: 0, strongSell: 0 }, { symbol: "MSFT", period: "2026-12-01", strongBuy: 22, buy: 40, hold: 2, sell: 0, strongSell: 0 }])],
    ["finnhub.io/api/v1/stock/peers", () => jsonRes(["MSFT", "ORCL", "bad ticker", "NOW", "ORCL", "CRWD", "ZS"])],
    ["query1.finance.yahoo.com", () => jsonRes(yahooBars())],
  ]);
}

export function yahooBars() {
  const day = 86_400;
  const end = Math.floor(Date.UTC(2026, 11, 29, 21) / 1000);
  const timestamp: number[] = [];
  const close: number[] = [];
  for (let i = 45; i >= 0; i -= 1) {
    timestamp.push(end - i * day);
    close.push(100 + (45 - i)); // 100 → 145
  }
  return { chart: { result: [{ timestamp, indicators: { quote: [{ close }] } }] } };
}

export function resetAll() {
  clearFundamentalsCache();
  clearQuoteCache();
  resetFundLimiters();
}

