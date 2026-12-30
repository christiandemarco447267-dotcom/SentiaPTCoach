// Dec 29, 2026: Compare Coach — grounded data block, no-advice filter, route + quota.
import { beforeEach, describe, expect, it } from "vitest";
import { handle } from "../src/index";
import { parseFundamentals, type FundRow } from "../src/fundamentals";
import {
  ADVICE_PATTERNS,
  buildCompareData,
  COMPARE_DISCLAIMER,
  COMPARE_SYSTEM_PROMPT,
  hasAdvice,
  leaderOf,
  plainExplanation,
  scrubAdvice,
  validateCompareCoach,
} from "../src/compare-coach";
import { ctx, FakeKV, jsonRes, makeEnv, PAGES } from "./helpers";
import { finnhubMock, KEY, metricBody, MSFT_METRIC, MSFT_PROFILE, NOW, resetAll } from "./fundamentals-fixtures";

// ---- Compare Coach: no-advice guarantees ------------------------------------------------------

const ROWS: FundRow[] = [
  { ...parseFundamentals("MSFT", MSFT_PROFILE, MSFT_METRIC, NOW), rec: { period: "2026-12-01", strongBuy: 22, buy: 40, hold: 2, sell: 0, strongSell: 0, total: 64 } },
  { ...parseFundamentals("GOOGL", { name: "Alphabet Inc", finnhubIndustry: "Media" }, metricBody({ revenueGrowthTTMYoy: 14.2, netProfitMarginTTM: 32.8, peTTM: 26.1, "totalDebt/totalEquityQuarterly": 0.09, "52WeekPriceReturnDaily": 40.3 }), NOW), rec: null },
];

describe("compare coach", () => {
  beforeEach(resetAll);
  it("system prompt forbids advice and grounds on the data only", () => {
    expect(COMPARE_SYSTEM_PROMPT).toMatch(/Use ONLY the numbers/);
    expect(COMPARE_SYSTEM_PROMPT).toMatch(/Never use the words buy, sell, hold, recommend or should/);
    expect(COMPARE_SYSTEM_PROMPT).toMatch(/Never predict/);
  });

  it("data block quotes each number with its date and source, marks missing data, names leaders", () => {
    const d = buildCompareData(ROWS);
    expect(d).toContain("MSFT (Microsoft Corporation; industry: Technology) — source Finnhub, as of 2026-12-29, fundamentals through quarter ending 2026-09-30");
    expect(d).toContain("Net profit margin (TTM): 41.17%");
    expect(d).toContain("62 positive, 2 neutral, 0 negative of 64");
    expect(d).toContain("GOOGL");
    expect(d).toMatch(/GOOGL[\s\S]*Analyst ratings: not available/);
    expect(d).toContain("Debt / equity (latest quarter): lowest = GOOGL");
    expect(d).toContain("1-year price return: highest = GOOGL");
    expect(d).toContain("P/E ratio (TTM): lowest = MSFT");
    expect(d).toContain("Analyst ratings: no clear leader");
    expect(leaderOf(ROWS, "netMargin", true)).toBe("MSFT");
  });

  it("no-advice filter catches advice and verdict language", () => {
    for (const bad of [
      "You should buy MSFT.",
      "GOOGL is the better investment.",
      "MSFT looks undervalued here.",
      "Consider selling GOOGL.",
      "I recommend MSFT.",
      "GOOGL will outperform next year.",
      "It's a good pick for beginners.",
      "MSFT is cheap on a P/E basis.",
      "Investing in MSFT makes sense.",
      "Analysts say Strong Buy.",
      "Hold GOOGL for the long term.",
    ])
      expect(hasAdvice(bad), bad).toBe(true);
    for (const ok of ["MSFT has the highest net profit margin at 41.17%.", "Debt/equity shows how much a shareholder's equity is backed by debt.", "GOOGL shows the lowest debt / equity (0.09)."])
      expect(hasAdvice(ok), ok).toBe(false);
    expect(ADVICE_PATTERNS.length).toBeGreaterThan(5);
  });

  it("the rule-built explanation itself never contains advice", () => {
    const p = plainExplanation(ROWS);
    expect(hasAdvice(p)).toBe(false);
    expect(p).toContain("Highest: MSFT");
  });

  it("scrubs advice sentences, always ends with the disclaimer, falls back when too much was advice", () => {
    const mostlyOk = [
      "- Revenue growth shows how fast sales grew; MSFT is highest at 17.91%.",
      "- Net profit margin shows profit per $1 of sales; MSFT is highest at 41.17%.",
      "- P/E shows the price paid per $1 of profit; MSFT is lowest at 24.14.",
      "- Debt / equity shows borrowing; GOOGL is lowest at 0.09.",
      "- 1-year return is history only; GOOGL is highest at 40.3%.",
      "So you should buy GOOGL.",
      "No single number tells the whole story.",
    ].join("\n");
    const a = scrubAdvice(mostlyOk, ROWS);
    expect(a.fallback).toBe(false);
    expect(a.scrubbed).toBe(1);
    expect(a.text).not.toMatch(/should|buy/i);
    expect(a.text.endsWith(COMPARE_DISCLAIMER)).toBe(true);
    const b = scrubAdvice("Buy MSFT. Sell GOOGL. MSFT is the better investment. Fine.", ROWS);
    expect(b.fallback).toBe(true);
    expect(hasAdvice(b.text.replace(COMPARE_DISCLAIMER, ""))).toBe(false);
    expect(b.text.endsWith(COMPARE_DISCLAIMER)).toBe(true);
  });

  it("validates the request", () => {
    expect(validateCompareCoach({ symbols: ["MSFT"] }).ok).toBe(false);
    expect(validateCompareCoach({ symbols: ["MSFT", "GOOGL", "A", "B", "C"] }).ok).toBe(false);
    expect(validateCompareCoach({ symbols: ["msft", "googl"] })).toEqual({ ok: true, symbols: ["MSFT", "GOOGL"] });
  });

  it("route: counts one coach question, scrubs the AI answer, returns rows + disclaimer", async () => {
    const kv = new FakeKV();
    const env = makeEnv({ ...KEY, OPENAI_API_KEY: "sk-test" }, kv);
    const fin = finnhubMock();
    const ai: string[] = [];
    const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (new URL(url).hostname === "api.openai.com") {
        ai.push(String(init?.body));
        return jsonRes({
          choices: [
            {
              message: {
                content:
                  "- Revenue growth: sales growth over 12 months; MSFT is highest.\n- Net margin: profit per $1 of sales; MSFT is highest.\n- P/E: price per $1 of profit; MSFT is lowest.\n- Debt/equity: GOOGL is lowest.\n- 1-year return: GOOGL is highest.\nYou should buy MSFT.\nNo single number tells the whole story.",
              },
            },
          ],
        });
      }
      return fin.f(input, init);
    }) as typeof fetch;
    const req = new Request("https://api.test/compare/coach", { method: "POST", headers: { Origin: PAGES, "CF-Connecting-IP": "198.51.100.9", "Content-Type": "application/json" }, body: JSON.stringify({ symbols: ["MSFT", "GOOGL"] }) });
    const res = await handle(req, env, ctx, f, NOW);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { answer: string; ai: boolean; disclaimer: string; rows: FundRow[]; used: number };
    expect(body.ai).toBe(true);
    expect(body.answer).not.toMatch(/should|buy/i);
    expect(body.answer.endsWith(COMPARE_DISCLAIMER)).toBe(true);
    expect(body.rows.map((r) => r.symbol)).toEqual(["MSFT", "GOOGL"]);
    expect(body.used).toBe(1);
    expect(ai[0]).toContain("Net profit margin (TTM): 41.17%");
    expect(ai[0]).toContain("Never use the words buy, sell, hold");
  });
});
