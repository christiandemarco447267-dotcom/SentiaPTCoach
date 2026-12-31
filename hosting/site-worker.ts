// sentia-site Worker script. It runs ONLY for /video/* (assets.run_worker_first in hosting/wrangler.toml);
// every other page and file is still served straight from the asset store, free and unmetered.
// Job: answer byte-range requests for the promo videos (Safari needs 206 Partial Content to play them).
//
// Dec 31, 2026 (the video still didn't load on Christian's iPhone):
// - The asset store is asked with a fresh request (no client headers), so a client's If-None-Match or
//   Accept-Encoding can never turn into a bodiless 304 or a compressed body here.
// - The file's bytes are kept in memory for the life of this isolate (two ~4.5 MB files) and every answer
//   is an exact slice of them (see site-range.ts) instead of a streamed cut of a fresh download.
// - Older file names (…-v1/-v2/-v3) answer with the current cut, so a page or cache from before a new cut
//   still plays (they returned 404 after Dec 30).
// - POST /video/diag: the promo player reports a playback failure (error code + the browser's message) or
//   its first successful start. Logged to Workers Logs (3-day retention) with a coarse browser label only;
//   no IP, no cookies. Each media request also logs its Range headers and the answer.
// - Dec 31 PM: the same report is also kept 3 days in KV (binding DIAG_KV, keys "sitediag:<time>:<rand>"),
//   because Workers Logs can't be read with Hark's API token. At most 30 writes per isolate per hour.
import { rangeResponse } from "./site-range";

type KvLike = { put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void> };
type Env = { ASSETS: { fetch(request: Request): Promise<Response> }; DIAG_KV?: KvLike };
type Ctx = { waitUntil(p: Promise<unknown>): void };

/** The current cut. Keep in sync with PROMO in src/lib/promo-video.ts (a unit test checks it). */
export const CURRENT_VIDEO = {
  wide: "/video/sentia-promo-wide-v4.mp4",
  vertical: "/video/sentia-promo-vertical-v4.mp4",
  captions: "/video/sentia-promo-v4.en.vtt",
} as const;

/** Maps an older versioned promo name to the current file; anything else is left as it is. */
export function currentPath(pathname: string): string {
  const cut = /^\/video\/sentia-promo-(wide|vertical)-v\d+\.mp4$/.exec(pathname);
  if (cut) return cut[1] === "wide" ? CURRENT_VIDEO.wide : CURRENT_VIDEO.vertical;
  if (/^\/video\/sentia-promo-v\d+\.en\.vtt$/.test(pathname)) return CURRENT_VIDEO.captions;
  return pathname;
}

/** A coarse browser label for logs ("iOS 18_7 Safari 27.4", "iOS CriOS 131"), never the full UA. */
export function browserLabel(ua: string | null): string {
  if (!ua) return "unknown";
  const ios = /(?:iPhone|iPad|iPod)/.test(ua) ? (/(?:iPhone OS|CPU OS) (\d+_\d+)/.exec(ua)?.[1] ?? "?") : null;
  const crios = /CriOS\/(\d+)/.exec(ua)?.[1];
  const safari = /Version\/(\d+(?:\.\d+)?)/.exec(ua)?.[1];
  const core = /AppleCoreMedia\/([\w.]+)/.exec(ua)?.[1];
  const chrome = /Chrome\/(\d+)/.exec(ua)?.[1];
  const firefox = /Firefox\/(\d+)/.exec(ua)?.[1];
  const os = ios ? `iOS ${ios}` : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "other";
  const br = core ? `CoreMedia ${core}` : crios ? `CriOS ${crios}` : firefox ? `Firefox ${firefox}` : chrome ? `Chrome ${chrome}` : safari ? `Safari ${safari}` : "other";
  return `${os} ${br}`.slice(0, 60);
}

const MAX_FILE = 25 * 1024 * 1024;
type Entry = { data: ArrayBuffer; etag: string | null; type: string | null; base: Headers };
const memory = new Map<string, Promise<Entry | Response>>();

async function load(env: Env, origin: string, path: string): Promise<Entry | Response> {
  const res = await env.ASSETS.fetch(new Request(origin + path, { method: "GET" }));
  if (res.status !== 200) return res;
  const len = Number(res.headers.get("Content-Length") ?? NaN);
  if (Number.isFinite(len) && len > MAX_FILE) return res; // not expected under /video/; served as-is
  const data = await res.arrayBuffer();
  return { data, etag: res.headers.get("ETag"), type: res.headers.get("Content-Type"), base: new Headers(res.headers) };
}

function getFile(env: Env, origin: string, path: string): Promise<Entry | Response> {
  const hit = memory.get(path);
  if (hit) return hit;
  const p = load(env, origin, path).then((r) => {
    if (r instanceof Response) memory.delete(path); // only good files stay
    return r;
  }, (e: unknown) => {
    memory.delete(path);
    throw e;
  });
  memory.set(path, p);
  return p;
}

let diagCount = 0;
let diagMinute = 0;
let kvWrites = 0;
let kvHour = 0;
/** Diag reports kept in KV per isolate per hour (KV Free: 1,000 writes a day for the whole account). Not exported: a Worker module may only export handlers (workerd rejects a number). */
const DIAG_KV_PER_HOUR = 30;
const DIAG_KV_TTL = 3 * 24 * 60 * 60;

function clip(v: unknown, max: number): string | number | boolean | null {
  if (typeof v === "number" && Number.isFinite(v)) return Math.round(v * 1000) / 1000;
  if (typeof v === "boolean") return v;
  if (typeof v === "string") return v.replace(/[\u0000-\u001f]/g, " ").slice(0, max);
  return null;
}

async function diag(request: Request, env: Env, ctx?: Ctx): Promise<Response> {
  const minute = Math.floor(Date.now() / 60000);
  if (minute !== diagMinute) {
    diagMinute = minute;
    diagCount = 0;
  }
  if (++diagCount > 120) return new Response(null, { status: 429 });
  let body: Record<string, unknown> = {};
  try {
    const text = (await request.text()).slice(0, 2000);
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === "object") body = parsed as Record<string, unknown>;
  } catch {
    return new Response(null, { status: 400 });
  }
  const fields = ["event", "code", "message", "src", "rs", "ns", "attempt", "t", "phase", "vertical", "online", "conn", "sw", "el", "muted", "vol", "paused", "at", "as", "ui"] as const;
  const out: Record<string, unknown> = { kind: "promo-diag", browser: browserLabel(request.headers.get("User-Agent")) };
  for (const f of fields) {
    const v = clip(body[f], f === "message" ? 300 : 80);
    if (v !== null) out[f] = v;
  }
  const line = JSON.stringify(out);
  console.log(line);
  const hour = Math.floor(Date.now() / 3600000);
  if (hour !== kvHour) {
    kvHour = hour;
    kvWrites = 0;
  }
  if (env.DIAG_KV && kvWrites < DIAG_KV_PER_HOUR) {
    kvWrites++;
    const key = `sitediag:${new Date().toISOString()}:${Math.random().toString(36).slice(2, 8)}`;
    const put = env.DIAG_KV.put(key, line, { expirationTtl: DIAG_KV_TTL }).catch(() => undefined);
    if (ctx) ctx.waitUntil(put);
    else await put;
  }
  return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
}

const worker = {
  async fetch(request: Request, env: Env, ctx?: Ctx): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/video/diag") {
      if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
      return diag(request, env, ctx);
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
    }
    const path = currentPath(url.pathname);
    const file = await getFile(env, url.origin, path);
    const res = file instanceof Response ? file : rangeResponse(request, file.data, file);
    console.log(
      JSON.stringify({
        kind: "video",
        path: url.pathname,
        served: path === url.pathname ? undefined : path,
        method: request.method,
        range: request.headers.get("Range"),
        ifRange: request.headers.get("If-Range") ?? undefined,
        ifNoneMatch: request.headers.has("If-None-Match") || undefined,
        acceptEncoding: request.headers.get("Accept-Encoding") ?? undefined,
        playbackSession: request.headers.has("X-Playback-Session-Id") || undefined,
        browser: browserLabel(request.headers.get("User-Agent")),
        status: res.status,
        length: res.headers.get("Content-Length"),
        contentRange: res.headers.get("Content-Range") ?? undefined,
      }),
    );
    // A non-200 from the store (404…) is passed through as it is. Clone so the cached entry is never consumed.
    return file instanceof Response ? file.clone() : res;
  },
};

export default worker;
