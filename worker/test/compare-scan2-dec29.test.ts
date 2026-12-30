// Dec 29, 2026 bug-scan follow-up: Compare Coach gives the question back when the answer is the built-in
// explanation, and bank / implausible numbers never reach the model.
import { beforeEach, describe, expect, it } from "vitest";
import { handle } from "../src/index";
import { parseFundamentals, type FundRow } from "../src/fundamentals";
import { buildCompareData, leaderOf, notComparable, plainExplanation } from "../src/compare-coach";
import faq from "../src/support-faq.json";
import { ctx, FakeKV, jsonRes, makeEnv, PAGES } from "./helpers";
import { finnhubMock, KEY, metricBody, NOW, resetAll } from "./fundamentals-fixtures";

const ask = (ip: string) =>
  new Request("https://api.test/compare/coach", { method: "POST", headers: { Origin: PAGES, "CF-Connecting-IP": ip, "Content-Type": "application/json" }, body: JSON.stringify({ symbols: ["MSFT", "GOOGL"] }) });

/** Finnhub fake + an OpenAI fake answering with `answer` (or failing with a 500 when null). */
function withAi(answer: string | null) {
  const fin = finnhubMock();
  let calls = 0;
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (new URL(url).hostname === "api.openai.com") {
      calls += 1;
      return answer === null ? new Response("boom", { status: 500 }) : jsonRes({ choices: [{ message: { content: answer } }] });
    }
    return fin.f(input, init);
  }) as typeof fetch;
  return { f, calls: () => calls };
}

const counters = (kv: FakeKV) => [...kv.store.entries()].filter(([k]) => k.startsWith("rl:coach")).map(([k, v]) => [k.split(":")[1], v]);

describe("Compare Coach: built-in answers don't use up a coach question", () => {
  beforeEach(resetAll);

  it("provider failure → built-in text, used back to 0, every free counter (account/guest/network/site) restored", async () => {
    const kv = new FakeKV();
    const env = makeEnv({ ...KEY, OPENAI_API_KEY: "sk-test" }, kv);
    const ai = withAi(null);
    const res = await handle(ask("198.51.100.21"), env, ctx, ai.f, NOW);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ai: boolean; used: number; answer: string };
    expect(body.ai).toBe(false);
    expect(body.used).toBe(0);
    expect(ai.calls()).toBeGreaterThan(0);
    for (const [, v] of counters(kv)) expect(v).toBe("0");
    expect(counters(kv).map(([k]) => k).sort()).toEqual(["coach", "coach-free", "coach-guest-total", "coach-total"]);
  });

  it("an answer scrubbed down to the built-in text is also given back; a real AI answer still counts 1", async () => {
    const kv = new FakeKV();
    const env = makeEnv({ ...KEY, OPENAI_API_KEY: "sk-test" }, kv);
    const advice = withAi("You should buy MSFT. Sell GOOGL now. MSFT is undervalued. I recommend MSFT.");
    const a = (await (await handle(ask("198.51.100.22"), env, ctx, advice.f, NOW)).json()) as { ai: boolean; used: number };
    expect(a).toMatchObject({ ai: false, used: 0 });
    const good = withAi(
      "- Revenue growth: sales growth over 12 months; MSFT is highest.\n- Net margin: profit per $1 of sales; MSFT is highest.\n- P/E: MSFT is lowest.\n- 1-year return: GOOGL is highest.\nNo single number tells the whole story.",
    );
    const b = (await (await handle(ask("198.51.100.22"), env, ctx, good.f, NOW + 20_000)).json()) as { ai: boolean; used: number };
    expect(b).toMatchObject({ ai: true, used: 1 });
  });

  it("5 failed answers in a row never lock a guest out of the 5 free questions", async () => {
    const kv = new FakeKV();
    const env = makeEnv({ ...KEY, OPENAI_API_KEY: "sk-test" }, kv);
    const fail = withAi(null);
    for (let i = 0; i < 6; i += 1) expect((await handle(ask("198.51.100.23"), env, ctx, fail.f, NOW + i * 20_000)).status).toBe(200);
    const ok = withAi("- Revenue growth: MSFT is highest.\n- Net margin: MSFT is highest.\n- P/E: MSFT is lowest.\nNo single number tells the whole story.");
    const r = (await (await handle(ask("198.51.100.23"), env, ctx, ok.f, NOW + 200_000)).json()) as { ai: boolean; used: number };
    expect(r).toMatchObject({ ai: true, used: 1 });
  });
});

describe("Compare Coach: numbers that don't compare never reach the model", () => {
  const JPM: FundRow = parseFundamentals("JPM", { name: "JPMorgan Chase & Co", finnhubIndustry: "Banking" }, metricBody({ revenueGrowthTTMYoy: 108.98, netProfitMarginTTM: 33.12, peTTM: 15.2, "totalDebt/totalEquityQuarterly": 2.41, "52WeekPriceReturnDaily": 30.1 }), NOW);
  const ODD: FundRow = parseFundamentals("ODD", { name: "Odd Co", finnhubIndustry: "Technology" }, metricBody({ revenueGrowthTTMYoy: 12, netProfitMarginTTM: -250.5, peTTM: 20 }), NOW);
  const MSFT: FundRow = parseFundamentals("MSFT", { name: "Microsoft", finnhubIndustry: "Technology" }, metricBody({ revenueGrowthTTMYoy: 17.91, netProfitMarginTTM: 41.17, peTTM: 24.1, "totalDebt/totalEquityQuarterly": 0.23 }), NOW);

  it("bank revenue / margin / debt and an implausible margin are replaced by 'not available (reason)'", () => {
    const d = buildCompareData([JPM, ODD, MSFT]);
    expect(d).not.toContain("108.98");
    expect(d).not.toContain("33.12");
    expect(d).not.toContain("2.41");
    expect(d).not.toContain("-250.5");
    expect(d).toContain("Revenue growth (TTM, year over year): not available (not comparable for banks)");
    expect(d).toContain("Net profit margin (TTM): not available (data looks off)");
    expect(d).toContain("P/E ratio (TTM): 15.2"); // P/E still compares for banks
    expect(d).toContain("Revenue growth (TTM, year over year): highest = MSFT");
    expect(leaderOf([JPM, MSFT], "revenueGrowth", true)).toBe(null);
    expect(leaderOf([JPM, MSFT], "debtToEquity", false)).toBe(null);
    expect(plainExplanation([JPM, MSFT])).toContain("Revenue growth (TTM, year over year): how much sales grew over the last 12 months vs the year before. No clear leader");
    expect(notComparable({ industry: "Insurance", revenueGrowth: 5, netMargin: 5 }, "netMargin")).toBe("Not comparable for insurers");
    expect(notComparable({ industry: "Technology", revenueGrowth: 100, netMargin: -100 }, "revenueGrowth")).toBe(null);
  });
});

describe("Help chat FAQ covers the newer features", () => {
  it("has Reset workspace, basket, Markets, score goal and Compare answers", () => {
    const ids = faq.faqs.map((f) => f.id);
    for (const id of ["reset-workspace", "basket", "markets-page", "market-explorer", "score-goal", "compare-coach"]) expect(ids).toContain(id);
    expect(new Set(ids).size).toBe(ids.length);
    const compare = faq.faqs.find((f) => f.id === "compare-coach");
    expect(compare?.a).toMatch(/banks and insurers/);
  });
});
