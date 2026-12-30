// Dec 29, 2026 (first live OpenAI test): the default model reasons before answering. With a 450-token cap some
// calls spent everything on reasoning and returned no text, so users got the built-in explanation. The request
// now leaves room (1200) and asks for low reasoning effort on reasoning models only; markdown bold is stripped.
import { describe, expect, it } from "vitest";
import { parseFundamentals, type FundRow } from "../src/fundamentals";
import { buildCompareRequest, COMPARE_ANSWER_TOKENS, COMPARE_DISCLAIMER, COMPARE_MAX_TOKENS, isOpenAIReasoningModel, scrubAdvice } from "../src/compare-coach";
import { metricBody, MSFT_METRIC, MSFT_PROFILE, NOW } from "./fundamentals-fixtures";

const ROWS: FundRow[] = [
  parseFundamentals("MSFT", MSFT_PROFILE, MSFT_METRIC, NOW),
  parseFundamentals("PANW", { name: "Palo Alto Networks", finnhubIndustry: "Technology" }, metricBody({ netProfitMarginTTM: 3.65 }), NOW),
];

describe("compare coach request", () => {
  it("reasoning models get room and low effort; others get no reasoning_effort", () => {
    expect(COMPARE_MAX_TOKENS).toBeGreaterThanOrEqual(1000);
    for (const m of ["gpt-6-luna", "gpt-5-mini", "o4-mini", "gpt-10"]) expect(isOpenAIReasoningModel(m)).toBe(true);
    for (const m of ["gpt-4o", "gpt-4.1-mini", "claude-haiku-5-5"]) expect(isOpenAIReasoningModel(m)).toBe(false);
    const r = JSON.parse(String(buildCompareRequest("openai", "gpt-6-luna", "k", ROWS).init.body)) as Record<string, unknown>;
    expect(r.reasoning_effort).toBe("low");
    expect(r.max_completion_tokens).toBe(COMPARE_MAX_TOKENS);
    const plain = JSON.parse(String(buildCompareRequest("openai", "gpt-4o", "k", ROWS).init.body)) as Record<string, unknown>;
    expect("reasoning_effort" in plain).toBe(false);
    const claude = JSON.parse(String(buildCompareRequest("anthropic", "claude-haiku-5-5", "k", ROWS).init.body)) as Record<string, unknown>;
    expect("reasoning_effort" in claude).toBe(false);
    expect(claude.max_tokens).toBe(COMPARE_ANSWER_TOKENS); // no reasoning headroom for non-reasoning models (Dec 29 coach fix)
  });

  it("markdown bold is removed; the answer still ends with the disclaimer", () => {
    const s = scrubAdvice(
      "- **Net profit margin** measures profit per $1 of sales. MSFT is highest at **41.17%**.\n- P/E compares price with earnings.\n- Debt / equity compares debt with equity.\nNo single number tells the whole story.",
      ROWS,
    );
    expect(s.fallback).toBe(false);
    expect(s.text).not.toContain("**");
    expect(s.text).toContain("MSFT is highest at 41.17%");
    expect(s.text.endsWith(COMPARE_DISCLAIMER)).toBe(true);
  });
});
