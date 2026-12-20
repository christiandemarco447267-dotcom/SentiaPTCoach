// Crash and error reports → the Sentia API (/client-error on api.sentiacoach.com), which emails the
// owner at most once per error per hour. Fire-and-forget: reporting can never break the app.
//
// What is sent: the error message and stack (emails, long numbers, token-like strings and URL query
// strings removed here and again on the server), the page path, the app version, and, when signed in,
// an anonymous account id (a one-way hash of the account id, never the email). Nothing else.
import { apiUrl } from "./api-config";

export type ReportKind = "error" | "unhandledrejection" | "boundary";

const MAX_PER_PAGE = 5;
const MIN_GAP_MS = 2000;
const sent = new Set<string>();
let count = 0;
let lastAt = 0;
let installed = false;
let anonAccount: string | null = null;

/** Same scrubbing the server applies, so nothing personal ever leaves the device. */
export function scrubText(text: string): string {
  return text
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]")
    .replace(/(https?:\/\/[^\s?#)]+)[?#][^\s)]*/g, "$1")
    .replace(/[A-Za-z0-9_-]{32,}/g, "[redacted]")
    .replace(/\d{6,}/g, "#");
}

const NOISE = [/ResizeObserver loop/i, /^Script error\.?$/i, /AbortError/i, /The operation was aborted/i, /^Load failed$/i];

export type ErrorPayload = { kind: ReportKind; message: string; stack: string; path: string; release: string; account?: string };

/** Build the report body, or null for noise (browser extensions, aborted requests, opaque cross-origin errors). */
export function buildPayload(kind: ReportKind, error: unknown, path: string): ErrorPayload | null {
  const e = error as { message?: unknown; stack?: unknown; name?: unknown } | null;
  const raw =
    error instanceof Error
      ? `${error.name && error.name !== "Error" ? `${error.name}: ` : ""}${error.message}`
      : typeof e?.message === "string"
        ? e.message
        : typeof error === "string"
          ? error
          : (() => {
              try {
                return JSON.stringify(error)?.slice(0, 200) ?? String(error);
              } catch {
                return String(error);
              }
            })();
  const message = scrubText(String(raw ?? "").replace(/\s+/g, " ").trim()).slice(0, 300);
  const stack = typeof e?.stack === "string" ? e.stack : "";
  if (!message || NOISE.some((re) => re.test(message)) || /extension:\/\//.test(stack)) return null;
  const cleanStack = stack
    .split("\n")
    .map((l) => scrubText(l.trim()))
    .filter(Boolean)
    .slice(0, 10)
    .join("\n")
    .slice(0, 1500);
  const safePath = /^\/[A-Za-z0-9/_.-]{0,99}$/.test(path) ? path : "/";
  return {
    kind,
    message,
    stack: cleanStack,
    path: safePath,
    release: (process.env.NEXT_PUBLIC_APP_VERSION ?? "").slice(0, 40),
    ...(anonAccount ? { account: anonAccount } : {}),
  };
}

/** Remember the signed-in account as an anonymous one-way hash (null when signed out). */
export function setErrorReportAccount(uid: string | null): void {
  if (!uid) {
    anonAccount = null;
    return;
  }
  if (typeof crypto === "undefined" || !crypto.subtle) return;
  void crypto.subtle
    .digest("SHA-256", new TextEncoder().encode(`sentia-error-report:${uid}`))
    .then((d) => {
      anonAccount = Array.from(new Uint8Array(d).slice(0, 8), (b) => b.toString(16).padStart(2, "0")).join("");
    })
    .catch(() => undefined);
}

function enabled(): boolean {
  if (typeof window === "undefined") return false;
  if (process.env.NODE_ENV !== "production") return false;
  // Only real sites and the mobile apps report (not someone's local test server).
  const host = window.location.hostname;
  return host !== "localhost" && host !== "127.0.0.1" ? true : window.location.protocol === "capacitor:" || window.location.protocol === "https:";
}

/** Send one report (deduped per page load, at most 5 per page, one per 2 s). Never throws. */
export function reportError(kind: ReportKind, error: unknown): void {
  try {
    if (!enabled()) return;
    const payload = buildPayload(kind, error, window.location.pathname);
    if (!payload) return;
    const key = `${payload.kind}|${payload.message}|${payload.stack.split("\n")[1] ?? ""}`;
    const now = Date.now();
    if (sent.has(key) || count >= MAX_PER_PAGE || now - lastAt < MIN_GAP_MS) return;
    sent.add(key);
    count += 1;
    lastAt = now;
    // text/plain keeps this a "simple" request (no CORS preflight); keepalive lets it finish during a reload.
    void fetch(apiUrl("/client-error"), {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=UTF-8" },
      body: JSON.stringify(payload),
      keepalive: true,
      credentials: "omit",
      cache: "no-store",
    }).catch(() => undefined);
  } catch {
    // reporting must never cause an error of its own
  }
}

/** Listen for uncaught errors and unhandled promise rejections (once per page). */
export function installErrorReporting(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;
  window.addEventListener("error", (event) => {
    // Resource load errors (a missing image) have no error object; skip them.
    if (!(event instanceof ErrorEvent)) return;
    reportError("error", event.error ?? event.message);
  });
  window.addEventListener("unhandledrejection", (event) => reportError("unhandledrejection", event.reason));
}

/** Test helper: forget what was sent. */
export function resetErrorReporting(): void {
  sent.clear();
  count = 0;
  lastAt = 0;
}
