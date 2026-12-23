import type { Env } from "./env";
import { trimTrailingSlashes } from "./text";

export const DEFAULT_ORIGINS = [
  "https://christiandemarco447267-dotcom.github.io",
  "https://sentiacoach.com",
  "https://www.sentiacoach.com",
];

/**
 * Origins the Sentia mobile apps (Capacitor) load from. Always allowed, whatever ALLOWED_ORIGINS says:
 * iOS serves the app from capacitor://localhost, Android from https://localhost (http://localhost
 * if the scheme is switched to http). They are not reachable by other websites.
 * Keep in sync with NATIVE_APP_ORIGINS in src/lib/platform.ts.
 */
export const NATIVE_APP_ORIGINS = ["capacitor://localhost", "https://localhost", "http://localhost"];

/** Allowed browser origins: the configured list, the native app origins, plus any localhost / 127.0.0.1 port (for local testing). */
export function isAllowedOrigin(origin: string | null, env: Env): boolean {
  if (!origin) return false;
  if (NATIVE_APP_ORIGINS.includes(origin)) return true;
  const configured = (env.ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((o) => trimTrailingSlashes(o.trim()))
    .filter(Boolean);
  const list = configured.length ? configured : DEFAULT_ORIGINS;
  if (list.includes(origin)) return true;
  return /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/.test(origin);
}

export function corsHeaders(origin: string | null, env: Env): Record<string, string> {
  if (!isAllowedOrigin(origin, env) || !origin) return { Vary: "Origin" };
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "X-Content-Type-Options": "nosniff", ...headers },
  });
}

export function errorJson(status: number, error: string, headers: Record<string, string> = {}): Response {
  return json({ error }, status, headers);
}

/** Client IP as Cloudflare reports it (falls back to a constant in tests / local dev). */
export function clientIp(request: Request): string {
  return request.headers.get("CF-Connecting-IP") ?? request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ?? "local";
}

/** Read a JSON body with a hard size cap. Returns null when too big or not JSON. */
/** Content type of a gzip-compressed JSON body (large account saves, Dec 23, 2026). */
export const GZIP_JSON = "application/vnd.sentia.json+gzip";

/** Read at most `maxBytes` of a stream; null when it is longer. */
async function readCapped(stream: ReadableStream<Uint8Array>, maxBytes: number): Promise<Uint8Array | null> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

/**
 * Parse a JSON body of at most `maxBytes` UTF-8 bytes (null when too large or not JSON). A body
 * sent as GZIP_JSON is decompressed first and the limit applies to the decompressed bytes, so a
 * large save fits a keepalive request on page close and uses less data (F40).
 */
export async function readJson(request: Request, maxBytes: number): Promise<unknown | null> {
  const declared = Number(request.headers.get("Content-Length") ?? "0");
  if (declared > maxBytes) return null;
  const gz = (request.headers.get("Content-Type") ?? "").toLowerCase().startsWith(GZIP_JSON);
  let bytes: Uint8Array | null;
  try {
    if (!request.body) bytes = new Uint8Array(0);
    else if (gz) bytes = await readCapped(request.body.pipeThrough(new DecompressionStream("gzip")), maxBytes);
    else bytes = await readCapped(request.body, maxBytes);
  } catch {
    return null;
  }
  if (!bytes) return null;
  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  } catch {
    return null;
  }
}

/** Constant-time string comparison (for the admin token). */
export function safeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  const len = Math.max(x.length, y.length);
  for (let i = 0; i < len; i += 1) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

export function isAdmin(request: Request, env: Env): boolean {
  const token = env.ADMIN_TOKEN;
  if (!token || token.length < 16) return false;
  const header = request.headers.get("Authorization") ?? "";
  const given = header.startsWith("Bearer ") ? header.slice(7) : "";
  return given.length > 0 && safeEqual(given, token);
}

/** Today's date (UTC) as YYYY-MM-DD — the bucket for daily counters. */
export function dayKey(now: number = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10);
}

/** One-way hash so raw IP addresses are never stored. */
export async function hashIp(ip: string, salt: string): Promise<string> {
  const data = new TextEncoder().encode(`${salt}:${ip}`);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest).slice(0, 12), (b) => b.toString(16).padStart(2, "0")).join("");
}
