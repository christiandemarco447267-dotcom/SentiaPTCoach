// Dec 29, 2026: every LLM call goes through ai-call.ts — reasoning headroom + low effort, one retry when the
// answer comes back empty (finish_reason "length" with no text), markdown clean-up, and counted outcomes so a
// silent fallback shows up in /stats. A retry happens inside one request, so it never counts twice.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handle, resetSupportLimiter } from "../src/index";
import {
  buildAiRequest,
  cleanAiText,
  completeWithRetry,
  readCompletion,
  readSseLine,
  REASONING_HEADROOM,
  retryBudget,
  summarizeAi,
  tokenBudget,
} from "../src/ai-call";
import { COACH_MAX_TOKENS } from "../src/plans";
import { SUPPORT_MAX_OUTPUT_TOKENS } from "../src/support-chat";
import { COMPARE_DISCLAIMER } from "../src/compare-coach";
import { ctx, FakeKV, jsonRes, makeEnv, PAGES, sseStream } from "./helpers";
import { finnhubMock, KEY, NOW, resetAll } from "./fundamentals-fixtures";

const ADMIN = "admin-token-0123456789";
const body = (init?: RequestInit) => JSON.parse(String(init?.body)) as Record<string, unknown>;
const openaiHost = (input: RequestInfo | URL) => new URL(String(input instanceof Request ? input.url : input)).hostname === "api.openai.com";

/** OpenAI fetch mock answering each call from a list (the last answer repeats); records the request bodies. */
function scripted(answers: (() => Response)[], other?: typeof fetch) {
  const bodies: Record<string, unknown>[] = [];
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (openaiHost(input)) {
      bodies.push(body(init));
      const next = answers[Math.min(bodies.length - 1, answers.length - 1)] as () => Response;
      return next();
    }
    return other ? other(input, init) : new Response("not mocked", { status: 599 });
  }) as typeof fetch;
  return { f, bodies };
}

const chat = (content: string | null, finish = "stop") => () => jsonRes({ choices: [{ message: { content }, finish_reason: finish }] });
const sse = (parts: string[], finish = "stop") => () =>
  new Response(sseStream([...parts.map((p) => `data: ${JSON.stringify({ choices: [{ delta: { content: p }, finish_reason: null }] })}`), `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: finish }] })}`, "data: [DONE]"]));

const coachReq = (question: string, ip = "198.51.100.70") =>
  new Request("https://api.test/coach", { method: "POST", headers: { Origin: PAGES, "CF-Connecting-IP": ip, "Content-Type": "application/json" }, body: JSON.stringify({ question, context: "Cash: $1,000.00" }) });
const usageReq = (ip = "198.51.100.70") => new Request("https://api.test/coach/usage", { headers: { Origin: PAGES, "CF-Connecting-IP": ip } });
const statsReq = () => new Request("https://api.test/stats?days=1", { headers: { Authorization: `Bearer ${ADMIN}` } });
const supportReq = (question: string, ip = "198.51.100.71") =>
  new Request("https://api.test/support/chat", { method: "POST", headers: { Origin: PAGES, "CF-Connecting-IP": ip, "Content-Type": "application/json" }, body: JSON.stringify({ question }) });

type Stats = { summary: { ai: Record<string, Record<string, number>> } };

describe("ai-call: budgets and requests", () => {
  it("reasoning models get headroom + reasoning_effort low; others keep their budget and never get the field", () => {
    expect(tokenBudget("openai", "gpt-6-luna", 500)).toBe(500 + REASONING_HEADROOM);
    expect(tokenBudget("openai", "gpt-4o-mini", 500)).toBe(500);
    expect(tokenBudget("anthropic", "claude-haiku-5-5", 500)).toBe(500);
    expect(retryBudget(1200)).toBe(2400);
    expect(retryBudget(3000)).toBe(4000);
    const o = body(buildAiRequest("openai", "gpt-6-luna", "k", { system: "S", user: "U" }, 1200, true).init);
    expect(o).toMatchObject({ max_completion_tokens: 1200, reasoning_effort: "low", stream: true });
    expect("reasoning_effort" in body(buildAiRequest("openai", "gpt-4o", "k", { system: "S", user: "U" }, 500).init)).toBe(false);
    const a = body(buildAiRequest("anthropic", "claude-x", "k", { system: "S", user: "U" }, 500).init);
    expect(a).toMatchObject({ max_tokens: 500, system: "S" });
    expect("reasoning_effort" in a).toBe(false);
  });

  it("reads text + finish reason for both providers (non-streaming and SSE)", () => {
    expect(readCompletion("openai", { choices: [{ message: { content: "" }, finish_reason: "length" }] })).toEqual({ text: "", finish: "length" });
    expect(readCompletion("openai", { choices: [{ message: { content: null } }] })).toEqual({ text: "", finish: null });
    expect(readCompletion("anthropic", { content: [{ type: "text", text: " Hi " }], stop_reason: "max_tokens" })).toEqual({ text: "Hi", finish: "length" });
    expect(readCompletion("openai", "junk")).toEqual({ text: "", finish: null });
    expect(readSseLine("openai", 'data: {"choices":[{"delta":{},"finish_reason":"length"}]}')).toEqual({ text: "", finish: "length" });
    expect(readSseLine("anthropic", 'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}')).toEqual({ text: "", finish: "stop" });
    expect(readSseLine("openai", "data: {not json")).toEqual({ text: "", finish: null });
  });

  it("cleans markdown: plain drops markers; markdown keeps bold/lists and turns headings into bold", () => {
    expect(cleanAiText("## Steps\n- **Tap** Settings\n\n\n\n`Reset`", "plain")).toBe("Steps\n- Tap Settings\n\nReset");
    expect(cleanAiText("### Your score\n- **74** (Good)\n```\n", "markdown")).toBe("**Your score**\n- **74** (Good)");
  });
});

describe("ai-call: completeWithRetry", () => {
  const base = { provider: "openai" as const, model: "gpt-6-luna", key: "k", prompt: { system: "S", user: "U" }, answerTokens: 300 };

  it("empty content cut off by the budget → one retry with double the budget → retry_ok", async () => {
    const { f, bodies } = scripted([chat("", "length"), chat("Tap Forgot password.")]);
    const r = await completeWithRetry({ ...base, f });
    expect(r).toEqual({ text: "Tap Forgot password.", outcome: "retry_ok", attempts: 2 });
    expect(bodies.map((b) => b.max_completion_tokens)).toEqual([1000, 2000]);
  });

  it("answers first time → ok (no retry); empty twice → empty after exactly 2 calls", async () => {
    const one = scripted([chat("Hello")]);
    expect(await completeWithRetry({ ...base, f: one.f })).toMatchObject({ outcome: "ok", attempts: 1 });
    expect(one.bodies).toHaveLength(1);
    const none = scripted([chat(null, "length")]);
    expect(await completeWithRetry({ ...base, f: none.f })).toEqual({ text: "", outcome: "empty", attempts: 2 });
    expect(none.bodies).toHaveLength(2);
  });

  it("provider errors and timeouts are not retried and never throw", async () => {
    const err = scripted([() => new Response("bad key sk-123", { status: 401 })]);
    expect(await completeWithRetry({ ...base, f: err.f })).toEqual({ text: "", outcome: "provider_error", attempts: 1 });
    expect(err.bodies).toHaveLength(1);
    const slow = (async () => {
      throw Object.assign(new Error("t"), { name: "TimeoutError" });
    }) as unknown as typeof fetch;
    expect(await completeWithRetry({ ...base, f: slow })).toMatchObject({ outcome: "timeout" });
  });

  it("text that still hit the budget is kept but marked truncated", async () => {
    const { f } = scripted([chat("Partial answer", "length")]);
    expect(await completeWithRetry({ ...base, f })).toMatchObject({ text: "Partial answer", outcome: "truncated", attempts: 1 });
  });
});

describe("/coach (streaming): retry inside the stream, counted once", () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  afterEach(() => warn.mockRestore());

  it("first stream all reasoning (no text, finish length) → retried with a bigger budget; one question used", async () => {
    const kv = new FakeKV();
    const env = makeEnv({ OPENAI_API_KEY: "sk", ADMIN_TOKEN: ADMIN }, kv);
    const { f, bodies } = scripted([sse([], "length"), sse(["Your cash is ", "$1,000.00."])]);
    const res = await handle(coachReq("How much cash do I have?"), env, ctx, f, NOW);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("Your cash is $1,000.00.");
    expect(bodies.map((b) => b.max_completion_tokens)).toEqual([COACH_MAX_TOKENS.free + REASONING_HEADROOM, 2 * (COACH_MAX_TOKENS.free + REASONING_HEADROOM)]);
    expect(bodies[0]?.reasoning_effort).toBe("low");
    expect(res.headers.get("X-Coach-Used")).toBe("1");
    const usage = (await (await handle(usageReq(), env, ctx, f, NOW)).json()) as { used: number };
    expect(usage.used).toBe(1);
    await new Promise((r) => setTimeout(r, 0));
    const stats = (await (await handle(statsReq(), env, ctx, f, NOW)).json()) as Stats;
    expect(stats.summary.ai.coach).toMatchObject({ retry_ok: 1, retried: 1, empty: 0, fallbackRate: 0 });
  });

  it("empty after the retry → empty body (the app shows its built-in coach), counted as a fallback, logged without user text", async () => {
    const kv = new FakeKV();
    const env = makeEnv({ OPENAI_API_KEY: "sk", ADMIN_TOKEN: ADMIN }, kv);
    const { f, bodies } = scripted([sse([], "length")]);
    const secret = "my-secret-question-about-NVDA";
    const res = await handle(coachReq(secret, "198.51.100.72"), env, ctx, f, NOW);
    expect(await res.text()).toBe("");
    expect(bodies).toHaveLength(2);
    await new Promise((r) => setTimeout(r, 0));
    const stats = (await (await handle(statsReq(), env, ctx, f, NOW)).json()) as Stats;
    expect(stats.summary.ai.coach).toMatchObject({ empty: 1, retried: 1, fallbackRate: 1 });
    const logged = warn.mock.calls.map((c: unknown[]) => c.join(" ")).join("\n");
    expect(logged).toContain('"kind":"coach"');
    expect(logged).not.toContain(secret);
    expect(logged).not.toContain("1,000");
  });

  it("an answer that runs out mid-way is kept and marked with … (no second request)", async () => {
    const { f, bodies } = scripted([sse(["Part one"], "length")]);
    const res = await handle(coachReq("Explain everything", "198.51.100.73"), makeEnv({ OPENAI_API_KEY: "sk" }), ctx, f, NOW);
    expect(await res.text()).toBe("Part one …");
    expect(bodies).toHaveLength(1);
  });

  it("a provider error still answers 502 without the provider's body, and is counted", async () => {
    const kv = new FakeKV();
    const env = makeEnv({ OPENAI_API_KEY: "sk", ADMIN_TOKEN: ADMIN }, kv);
    const { f } = scripted([() => new Response('{"error":"sk-live-123"}', { status: 500 })]);
    const res = await handle(coachReq("hi there", "198.51.100.74"), env, ctx, f, NOW);
    expect(res.status).toBe(502);
    expect(await res.text()).not.toContain("sk-live");
    await new Promise((r) => setTimeout(r, 0));
    const stats = (await (await handle(statsReq(), env, ctx, f, NOW)).json()) as Stats;
    expect(stats.summary.ai.coach?.provider_error).toBe(1);
  });
});

describe("/support/chat and /compare/coach use the same retry", () => {
  beforeEach(() => {
    resetSupportLimiter();
    resetAll();
  });

  it("help chat: empty first answer → retry answers; markdown stripped; budget has reasoning room", async () => {
    const env = makeEnv({ OPENAI_API_KEY: "sk", ADMIN_TOKEN: ADMIN }, new FakeKV());
    const { f, bodies } = scripted([chat("", "length"), chat("**Tap** Forgot password on the sign-in screen.")]);
    const res = await handle(supportReq("I forgot my password"), env, ctx, f, NOW);
    expect(await res.json()).toMatchObject({ answered: true, answer: "Tap Forgot password on the sign-in screen." });
    expect(bodies[0]?.max_completion_tokens).toBe(SUPPORT_MAX_OUTPUT_TOKENS + REASONING_HEADROOM);
    await new Promise((r) => setTimeout(r, 0));
    const stats = (await (await handle(statsReq(), env, ctx, f, NOW)).json()) as Stats;
    expect(stats.summary.ai.support).toMatchObject({ retry_ok: 1, retried: 1 });
  });

  it("compare coach: empty first answer → retry → AI answer; one coach question counted", async () => {
    const env = makeEnv({ ...KEY, OPENAI_API_KEY: "sk", ADMIN_TOKEN: ADMIN }, new FakeKV());
    const good =
      "- Revenue growth: sales growth over 12 months; MSFT is highest.\n- Net margin: profit per $1 of sales; MSFT is highest.\n- P/E: price per $1 of profit.\n- Debt/equity compares debt with equity.\nNo single number tells the whole story.";
    const { f, bodies } = scripted([chat(null, "length"), chat(good)], finnhubMock().f);
    const req = new Request("https://api.test/compare/coach", { method: "POST", headers: { Origin: PAGES, "CF-Connecting-IP": "198.51.100.75", "Content-Type": "application/json" }, body: JSON.stringify({ symbols: ["MSFT", "GOOGL"] }) });
    const res = (await (await handle(req, env, ctx, f, NOW)).json()) as { ai: boolean; answer: string; used: number };
    expect(res.ai).toBe(true);
    expect(res.used).toBe(1);
    expect(res.answer.endsWith(COMPARE_DISCLAIMER)).toBe(true);
    expect(bodies.map((b) => b.max_completion_tokens)).toEqual([1200, 2400]);
  });
});

describe("summarizeAi", () => {
  it("adds outcomes per feature with a fallback share", () => {
    const s = summarizeAi({ ai_coach_ok: 7, ai_coach_retry_ok: 1, ai_coach_empty: 1, ai_coach_timeout: 1, ai_coach_retried: 2 });
    expect(s.coach).toMatchObject({ ok: 7, retry_ok: 1, empty: 1, timeout: 1, retried: 2, fallbackRate: 0.2 });
    expect(s.support.fallbackRate).toBe(0);
  });
});

// Hotfix (Dec 29, 2026, found by the live check minutes after #127): the Workers runtime's fetch throws
// "Illegal invocation" when called as a method (opts.f(...)), so every AI call came back provider_error.
describe("fetch is called as a plain function (Workers 'Illegal invocation')", () => {
  /** A fetch that, like the Workers runtime, refuses to run with a `this` other than undefined/globalThis. */
  function strictFetch(answer: () => Response): typeof fetch {
    return function (this: unknown) {
      if (this !== undefined && this !== globalThis) throw new TypeError("Illegal invocation");
      return Promise.resolve(answer());
    } as unknown as typeof fetch;
  }

  it("completeWithRetry", async () => {
    const r = await completeWithRetry({ provider: "openai", model: "gpt-6-luna", key: "k", prompt: { system: "S", user: "U" }, answerTokens: 300, f: strictFetch(chat("Hi there.")) });
    expect(r).toMatchObject({ text: "Hi there.", outcome: "ok" });
  });

  it("/coach streaming", async () => {
    const res = await handle(coachReq("hello coach", "198.51.100.79"), makeEnv({ OPENAI_API_KEY: "sk" }), ctx, strictFetch(sse(["Hello."])), NOW);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("Hello.");
  });
});
