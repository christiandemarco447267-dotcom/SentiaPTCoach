// One place for every LLM call the Worker makes (Ask Sentia /coach, Help chat /support/chat, Compare Coach).
//
// Why (Dec 29, 2026): the default OpenAI model (gpt-6-luna) reasons before it answers, and
// max_completion_tokens counts those hidden reasoning tokens. With a tight cap a call can spend the whole
// budget reasoning and come back with finish_reason "length" and no text, so the app quietly showed its
// built-in fallback. Found first on Compare Coach (#125); every call now goes through this helper:
//   - token budget = the answer's own budget + reasoning headroom (reasoning models only),
//   - reasoning_effort "low" for OpenAI reasoning models (others never get the field),
//   - an empty answer (empty content, or cut off by the budget before any text) is retried ONCE with a
//     bigger budget — inside the same request, so a retry never counts twice against the user's caps,
//   - light markdown clean-up,
//   - every outcome (ok / retried / fallback and why) is counted per day in the private usage stats
//     (GET /stats → summary.ai) and logged as one line with no user content, so silent fallback shows up.
import type { Env } from "./env";
import { recordBatch } from "./events";

export type AiProvider = "openai" | "anthropic";
export type AiKind = "coach" | "support" | "compare";
/** ok = answered first time; retry_ok = answered on the retry; the rest are fallbacks (or a cut-off answer). */
export type AiOutcome = "ok" | "retry_ok" | "truncated" | "empty" | "provider_error" | "timeout";
export const AI_KINDS: readonly AiKind[] = ["coach", "support", "compare"];
export const AI_OUTCOMES: readonly AiOutcome[] = ["ok", "retry_ok", "truncated", "empty", "provider_error", "timeout"];

/** Extra output tokens a reasoning model may spend thinking before the answer (measured Dec 29, 2026:
 *  gpt-6-luna used 0–370 reasoning tokens on coach / help questions; one at default effort ran out at 500). */
export const REASONING_HEADROOM = 700;
/** The single retry doubles the budget, up to this. */
export const RETRY_MAX_TOKENS = 4000;
export const REASONING_EFFORT = "low";

/** OpenAI reasoning models (gpt-5+, o-series) take reasoning_effort and spend output tokens on reasoning. */
export const isOpenAIReasoningModel = (model: string) => /^(gpt-([5-9]|\d{2,})|o\d)/i.test(model.trim());

/** Output-token budget for one call: the answer's budget, plus room to reason on reasoning models. */
export function tokenBudget(provider: AiProvider, model: string, answerTokens: number): number {
  return provider === "openai" && isOpenAIReasoningModel(model) ? answerTokens + REASONING_HEADROOM : answerTokens;
}

export const retryBudget = (budget: number) => Math.min(RETRY_MAX_TOKENS, Math.max(budget + 1, budget * 2));

export type AiPrompt = { system: string; user: string };

/** The provider request for one call (same shape the routes always used, plus reasoning_effort when it applies). */
export function buildAiRequest(
  provider: AiProvider,
  model: string,
  key: string,
  prompt: AiPrompt,
  maxTokens: number,
  stream = false,
): { url: string; init: RequestInit } {
  if (provider === "anthropic") {
    return {
      url: "https://api.anthropic.com/v1/messages",
      init: {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
        body: JSON.stringify({ model, max_tokens: maxTokens, system: prompt.system, ...(stream ? { stream: true } : {}), messages: [{ role: "user", content: prompt.user }] }),
      },
    };
  }
  return {
    url: "https://api.openai.com/v1/chat/completions",
    init: {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model,
        max_completion_tokens: maxTokens,
        ...(isOpenAIReasoningModel(model) ? { reasoning_effort: REASONING_EFFORT } : {}),
        ...(stream ? { stream: true } : {}),
        messages: [
          { role: "system", content: prompt.system },
          { role: "user", content: prompt.user },
        ],
      }),
    },
  };
}

/** "length" when the provider stopped because of the token budget. */
export type Finish = "stop" | "length" | "other" | null;

function normFinish(reason: unknown): Finish {
  if (reason === null || reason === undefined) return null;
  if (reason === "length" || reason === "max_tokens") return "length";
  if (reason === "stop" || reason === "end_turn" || reason === "stop_sequence") return "stop";
  return "other";
}

/** Text + finish reason from a non-streaming response body (either provider). */
export function readCompletion(provider: AiProvider, body: unknown): { text: string; finish: Finish } {
  if (!body || typeof body !== "object") return { text: "", finish: null };
  const b = body as Record<string, unknown>;
  if (provider === "anthropic") {
    const content = Array.isArray(b.content) ? (b.content as { type?: string; text?: string }[]) : [];
    return { text: content.filter((c) => c?.type === "text").map((c) => c.text ?? "").join("").trim(), finish: normFinish(b.stop_reason) };
  }
  const choice = Array.isArray(b.choices) ? (b.choices[0] as { message?: { content?: unknown }; finish_reason?: unknown } | undefined) : undefined;
  const content = choice?.message?.content;
  return { text: typeof content === "string" ? content.trim() : "", finish: normFinish(choice?.finish_reason) };
}

/** One SSE `data:` line → text delta and/or finish reason (either provider). */
export function readSseLine(provider: AiProvider, line: string): { text: string; finish: Finish } {
  const none = { text: "", finish: null as Finish };
  if (!line.startsWith("data:")) return none;
  const payload = line.slice(5).trim();
  if (!payload || payload === "[DONE]") return none;
  try {
    const d = JSON.parse(payload) as Record<string, unknown>;
    if (provider === "anthropic") {
      const delta = d.delta as { type?: string; text?: string; stop_reason?: unknown } | undefined;
      if (d.type === "content_block_delta" && delta?.type === "text_delta") return { text: delta.text ?? "", finish: null };
      if (d.type === "message_delta") return { text: "", finish: normFinish(delta?.stop_reason) };
      return none;
    }
    const choice = Array.isArray(d.choices) ? (d.choices[0] as { delta?: { content?: unknown }; finish_reason?: unknown } | undefined) : undefined;
    const c = choice?.delta?.content;
    return { text: typeof c === "string" ? c : "", finish: normFinish(choice?.finish_reason) };
  } catch {
    return none;
  }
}

/**
 * Markdown clean-up. "plain" (Help chat, Compare Coach: shown as plain text) drops bold/italic markers,
 * headings and code ticks. "markdown" (Ask Sentia renders a safe markdown subset) keeps bold and lists
 * and only turns headings into bold lines and drops code fences, which that renderer doesn't support.
 */
export function cleanAiText(text: string, mode: "plain" | "markdown"): string {
  let t = text.replace(/\r\n?/g, "\n").replace(/^```[a-z]*\s*$/gim, "");
  if (mode === "plain") {
    t = t
      .replace(/\*\*|__/g, "")
      .replace(/^#{1,6}\s+/gm, "")
      .replace(/`+/g, "");
  } else {
    t = t.replace(/^#{1,6}\s+(.+?)\s*#*\s*$/gm, "**$1**");
  }
  return t.replace(/\n{3,}/g, "\n\n").trim();
}

export type AiCallResult = { text: string; outcome: AiOutcome; attempts: number };

/**
 * A non-streaming call with the one retry. Never throws: a provider error, timeout or an empty answer
 * after the retry comes back as text "" with the outcome saying why (the route then uses its fallback).
 */
export async function completeWithRetry(opts: {
  provider: AiProvider;
  model: string;
  key: string;
  prompt: AiPrompt;
  answerTokens: number;
  f: typeof fetch;
  /** Per attempt; the retry only runs with at least 3 s left of `deadlineMs` (so the app's own timeout isn't hit). */
  timeoutMs?: number;
  deadlineMs?: number;
}): Promise<AiCallResult> {
  const deadline = Date.now() + (opts.deadlineMs ?? 24_000);
  // Call fetch as a plain function: the Workers runtime throws "Illegal invocation" for opts.f(...) (this = opts).
  const doFetch = opts.f;
  const first = tokenBudget(opts.provider, opts.model, opts.answerTokens);
  const budgets = [first, retryBudget(first)];
  for (let i = 0; i < budgets.length; i += 1) {
    const left = deadline - Date.now();
    if (i > 0 && left < 3000) return { text: "", outcome: "empty", attempts: i };
    const { url, init } = buildAiRequest(opts.provider, opts.model, opts.key, opts.prompt, budgets[i] as number);
    let res: Response;
    try {
      res = await doFetch(url, { ...init, signal: AbortSignal.timeout(Math.max(1000, Math.min(opts.timeoutMs ?? 15_000, left))) });
    } catch (error) {
      return { text: "", outcome: isTimeout(error) ? "timeout" : "provider_error", attempts: i + 1 };
    }
    if (!res.ok) return { text: "", outcome: "provider_error", attempts: i + 1 };
    let body: unknown;
    try {
      body = await res.json();
    } catch (error) {
      return { text: "", outcome: isTimeout(error) ? "timeout" : "provider_error", attempts: i + 1 };
    }
    const { text, finish } = readCompletion(opts.provider, body);
    if (text) return { text, outcome: finish === "length" ? "truncated" : i === 0 ? "ok" : "retry_ok", attempts: i + 1 };
  }
  return { text: "", outcome: "empty", attempts: budgets.length };
}

const isTimeout = (error: unknown) => error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");

export class AiHttpError extends Error {
  constructor(readonly status: number) {
    super(`AI provider error (${status}).`);
  }
}

/**
 * Streaming call with the one retry. The first request is made before this returns, so a provider error
 * still surfaces as AiHttpError (the route answers 502 and the app shows its fallback). The returned
 * stream is the answer's plain text. If the first attempt ends with no text, a second request with a
 * bigger budget runs inside the same stream (the client is still waiting for its first byte), and its
 * text is passed through. `onDone` gets the outcome once the stream ends.
 */
export async function streamWithRetry(opts: {
  provider: AiProvider;
  model: string;
  key: string;
  prompt: AiPrompt;
  answerTokens: number;
  f: typeof fetch;
  /** Per attempt. The retry only gets what is left of `deadlineMs` from the start. */
  timeoutMs?: number;
  deadlineMs?: number;
  onDone?: (r: { outcome: AiOutcome; attempts: number }) => void;
}): Promise<{ stream: ReadableStream<Uint8Array>; budget: number }> {
  const started = Date.now();
  const timeoutMs = opts.timeoutMs ?? 20_000;
  const deadline = started + (opts.deadlineMs ?? 35_000);
  const budget = tokenBudget(opts.provider, opts.model, opts.answerTokens);
  // Plain function call (opts.f(...) would run fetch with this = opts: "Illegal invocation" on Workers).
  const doFetch = opts.f;
  const open = async (maxTokens: number, ms: number) => {
    const { url, init } = buildAiRequest(opts.provider, opts.model, opts.key, opts.prompt, maxTokens, true);
    const res = await doFetch(url, { ...init, signal: AbortSignal.timeout(Math.max(1000, ms)) });
    if (!res.ok || !res.body) throw new AiHttpError(res.status);
    return res.body;
  };
  const firstBody = await open(budget, timeoutMs);
  const encoder = new TextEncoder();
  let finished = false;
  const done = (outcome: AiOutcome, attempts: number) => {
    if (finished) return;
    finished = true;
    opts.onDone?.({ outcome, attempts });
  };

  /** Pipe one provider stream to the controller; returns the text emitted and the finish reason. */
  async function pump(body: ReadableStream<Uint8Array>, controller: ReadableStreamDefaultController<Uint8Array>): Promise<{ emitted: number; finish: Finish }> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let emitted = 0;
    let finish: Finish = null;
    const handleLine = (line: string) => {
      const r = readSseLine(opts.provider, line);
      if (r.finish) finish = r.finish;
      if (!r.text) return;
      // Don't start an answer with blank lines (some models emit "\n\n" first).
      const text = emitted === 0 ? r.text.replace(/^\s+/, "") : r.text;
      if (!text) return;
      emitted += text.length;
      controller.enqueue(encoder.encode(text));
    };
    for (;;) {
      const { done: end, value } = await reader.read();
      if (end) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) handleLine(line);
    }
    buffer += decoder.decode();
    if (buffer) handleLine(buffer);
    return { emitted, finish };
  }

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let attempts = 1;
      try {
        const a = await pump(firstBody, controller);
        if (a.emitted > 0) {
          if (a.finish === "length") controller.enqueue(encoder.encode(" …"));
          done(a.finish === "length" ? "truncated" : "ok", attempts);
        } else {
          const left = deadline - Date.now();
          if (left < 3000) {
            done("empty", attempts);
          } else {
            attempts = 2;
            let body: ReadableStream<Uint8Array> | null = null;
            try {
              body = await open(retryBudget(budget), Math.min(timeoutMs, left));
            } catch (error) {
              done(error instanceof AiHttpError ? "provider_error" : isTimeout(error) ? "timeout" : "provider_error", attempts);
            }
            if (body) {
              const b = await pump(body, controller);
              if (b.emitted > 0 && b.finish === "length") controller.enqueue(encoder.encode(" …"));
              done(b.emitted > 0 ? (b.finish === "length" ? "truncated" : "retry_ok") : "empty", attempts);
            }
          }
        }
      } catch (error) {
        done(isTimeout(error) ? "timeout" : "provider_error", attempts);
      }
      controller.close();
    },
  });
  return { stream, budget };
}

/** Count one AI call's outcome in the day's private usage stats and log one content-free line. */
export async function recordAiOutcome(env: Env, kind: AiKind, outcome: AiOutcome, attempts: number, now: number): Promise<void> {
  const events: Record<string, number> = { [`ai_${kind}_${outcome}`]: 1 };
  if (attempts > 1) events[`ai_${kind}_retried`] = 1;
  if (outcome !== "ok" && outcome !== "retry_ok") {
    // No question, context or answer text here — just which feature and why.
    console.warn(JSON.stringify({ ai: "fallback", kind, outcome, attempts }));
  }
  if (!env.SENTIA_KV) return;
  try {
    await recordBatch(env, { events, pages: {} }, now);
  } catch {
    // Stats are best effort; never fail the answer over them.
  }
}

export type AiStats = Record<AiKind, Record<AiOutcome | "retried" | "fallbackRate", number>>;

/** summary.ai for /stats: per feature, each outcome's count, how many needed the retry, and the fallback share. */
export function summarizeAi(events: Record<string, number>): AiStats {
  const out = {} as AiStats;
  for (const kind of AI_KINDS) {
    const row = {} as Record<AiOutcome | "retried" | "fallbackRate", number>;
    let total = 0;
    let fallback = 0;
    for (const o of AI_OUTCOMES) {
      const n = events[`ai_${kind}_${o}`] ?? 0;
      row[o] = n;
      total += n;
      if (o === "empty" || o === "provider_error" || o === "timeout") fallback += n;
    }
    row.retried = events[`ai_${kind}_retried`] ?? 0;
    row.fallbackRate = total ? Math.round((fallback / total) * 1000) / 1000 : 0;
    out[kind] = row;
  }
  return out;
}
