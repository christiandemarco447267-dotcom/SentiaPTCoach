// Client for the AI coach (/coach on the Sentia API). Streams plain text. Every
// failure (no API, rate limit, timeout, provider error) is reported as a
// CoachFallback so the UI can answer with the built-in coach instead.
import { apiConfigured, apiUrl } from "./api-config";
import { currentToken } from "./sentia-accounts";
import { LIMITS } from "./validation";

// The server may retry once inside the same answer when the model spends its whole budget reasoning
// (Dec 29, 2026), so the first byte can take a little longer than one model call.
export const FIRST_BYTE_TIMEOUT_MS = 25_000;
export const TOTAL_TIMEOUT_MS = 45_000;
export const AI_QUESTION_MAX = LIMITS.coachQuestionMax;

export class CoachFallback extends Error {
  constructor(
    message: string,
    readonly reason: "not-configured" | "rate-limited" | "plan-limit" | "timeout" | "unavailable",
  ) {
    super(message);
  }
}

export function aiCoachConfigured(): boolean {
  return apiConfigured();
}

/** Stream an answer; `onText` receives the full text so far. Resolves with the final text. */
export async function askAiCoach(
  question: string,
  context: string,
  onText: (textSoFar: string) => void,
  opts: { fetchImpl?: typeof fetch; firstByteMs?: number; totalMs?: number; token?: string | null; onUsage?: (u: { plan: string; used: number; limit: number }) => void } = {},
): Promise<string> {
  if (!apiConfigured() && !opts.fetchImpl) throw new CoachFallback("AI coach isn't set up on this build.", "not-configured");
  const doFetch = opts.fetchImpl ?? fetch;
  const token = opts.token === undefined ? currentToken() : opts.token;
  const controller = new AbortController();
  let timedOut = false;
  const total = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, opts.totalMs ?? TOTAL_TIMEOUT_MS);
  let firstByte: ReturnType<typeof setTimeout> | null = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, opts.firstByteMs ?? FIRST_BYTE_TIMEOUT_MS);
  const clearFirst = () => {
    if (firstByte) clearTimeout(firstByte);
    firstByte = null;
  };

  try {
    const res = await doFetch(apiUrl("/coach"), {
      method: "POST",
      // Signed-in accounts send their session so the server applies their plan's allowance.
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      credentials: "omit",
      body: JSON.stringify({ question: question.slice(0, AI_QUESTION_MAX), context }),
      signal: controller.signal,
    });
    if (res.status === 429) {
      let msg = "AI coach limit reached for now.";
      let planLimit = false;
      try {
        const body = (await res.json()) as { error?: string; limitReached?: boolean; upgrade?: boolean; plan?: string; limit?: number };
        msg = body.error ?? msg;
        planLimit = body.limitReached === true && body.upgrade === true;
        if (body.limitReached && typeof body.limit === "number") opts.onUsage?.({ plan: body.plan ?? "free", used: body.limit, limit: body.limit });
      } catch {
        // keep default
      }
      throw new CoachFallback(msg, planLimit ? "plan-limit" : "rate-limited");
    }
    if (res.status === 503) throw new CoachFallback("AI coach isn't configured on the server.", "not-configured");
    if (!res.ok || !res.body) throw new CoachFallback(`AI coach unavailable (${res.status}).`, "unavailable");
    const used = Number(res.headers.get("X-Coach-Used"));
    const limit = Number(res.headers.get("X-Coach-Limit"));
    if (Number.isFinite(used) && Number.isFinite(limit) && limit > 0) opts.onUsage?.({ plan: res.headers.get("X-Coach-Plan") ?? "free", used, limit });

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let text = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      clearFirst();
      text += decoder.decode(value, { stream: true });
      onText(text);
    }
    text += decoder.decode();
    if (!text.trim()) throw new CoachFallback("AI coach returned an empty answer.", "unavailable");
    return text.trim();
  } catch (error) {
    if (error instanceof CoachFallback) throw error;
    if (timedOut) throw new CoachFallback("AI coach took too long to answer.", "timeout");
    throw new CoachFallback("Couldn't reach the AI coach.", "unavailable");
  } finally {
    clearFirst();
    clearTimeout(total);
  }
}
