// Byte-range answers for /video/* on sentiacoach.com (hosting/site-range.ts, run by hosting/site-worker.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { ifRangeAllows, parseRange, rangeResponse, videoContentType, withRange } from "../../hosting/site-range";
import worker, { CURRENT_VIDEO, browserLabel, currentPath } from "../../hosting/site-worker";
import * as siteWorkerModule from "../../hosting/site-worker";
import { PROMO } from "./promo-video";

const SIZE = 1000;
const bytes = new Uint8Array(SIZE).map((_, i) => i % 251);

function chunked(data: Uint8Array, chunk: number): ReadableStream<Uint8Array> {
  let i = 0;
  return new ReadableStream<Uint8Array>({
    pull(c) {
      if (i >= data.length) return c.close();
      c.enqueue(data.slice(i, i + chunk));
      i += chunk;
    },
  });
}
function asset(withLength = true): Response {
  const headers: Record<string, string> = { "Content-Type": "application/octet-stream", ETag: '"abc"' };
  if (withLength) headers["Content-Length"] = String(SIZE);
  return new Response(chunked(bytes, 64), { status: 200, headers });
}
const req = (range?: string, method = "GET") =>
  new Request("https://sentiacoach.com/video/sentia-promo-wide-v3.mp4", { method, headers: range ? { Range: range } : {} });

test("parseRange: single ranges, suffix, open end, clamping", () => {
  assert.deepEqual(parseRange("bytes=0-1", SIZE), { start: 0, end: 1 });
  assert.deepEqual(parseRange("bytes=100-", SIZE), { start: 100, end: 999 });
  assert.deepEqual(parseRange("bytes=-200", SIZE), { start: 800, end: 999 });
  assert.deepEqual(parseRange("bytes=-5000", SIZE), { start: 0, end: 999 });
  assert.deepEqual(parseRange("bytes=900-5000", SIZE), { start: 900, end: 999 });
  assert.deepEqual(parseRange("BYTES = 5 - 9", SIZE), { start: 5, end: 9 });
});

test("parseRange: ignore what can't be served as one range, 416 past the end", () => {
  assert.equal(parseRange(null, SIZE), null);
  assert.equal(parseRange("bytes=0-1,5-6", SIZE), null);
  assert.equal(parseRange("items=0-1", SIZE), null);
  assert.equal(parseRange("bytes=-", SIZE), null);
  assert.equal(parseRange("bytes=9-3", SIZE), null);
  assert.equal(parseRange("bytes=1000-", SIZE), "unsatisfiable");
  assert.equal(parseRange("bytes=5000-6000", SIZE), "unsatisfiable");
  assert.equal(parseRange("bytes=-0", SIZE), "unsatisfiable");
});

test("withRange: 206 with Content-Range for Safari's bytes=0-1 probe", async () => {
  const res = await withRange(req("bytes=0-1"), asset());
  assert.equal(res.status, 206);
  assert.equal(res.headers.get("Content-Range"), "bytes 0-1/1000");
  assert.equal(res.headers.get("Content-Length"), "2");
  assert.equal(res.headers.get("Accept-Ranges"), "bytes");
  assert.equal(res.headers.get("Content-Type"), "video/mp4");
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), bytes.slice(0, 2));
});

test("withRange: middle, suffix, no Content-Length from the store", async () => {
  const mid = await withRange(req("bytes=300-449"), asset());
  assert.equal(mid.status, 206);
  assert.deepEqual(new Uint8Array(await mid.arrayBuffer()), bytes.slice(300, 450));
  const tail = await withRange(req("bytes=-100"), asset(false));
  assert.equal(tail.status, 206);
  assert.equal(tail.headers.get("Content-Range"), "bytes 900-999/1000");
  assert.deepEqual(new Uint8Array(await tail.arrayBuffer()), bytes.slice(900));
});

test("withRange: whole file with Accept-Ranges, 416 past the end, HEAD has no body, 304/404 pass through", async () => {
  const full = await withRange(req(), asset());
  assert.equal(full.status, 200);
  assert.equal(full.headers.get("Accept-Ranges"), "bytes");
  assert.match(full.headers.get("Cache-Control") ?? "", /no-transform/);
  assert.equal((await full.arrayBuffer()).byteLength, SIZE);
  const past = await withRange(req("bytes=2000-"), asset());
  assert.equal(past.status, 416);
  assert.equal(past.headers.get("Content-Range"), "bytes */1000");
  const head = await withRange(req("bytes=0-99", "HEAD"), asset());
  assert.equal(head.status, 206);
  assert.equal(head.headers.get("Content-Length"), "100");
  assert.equal(head.body, null);
  assert.match(head.headers.get("Cache-Control") ?? "", /no-store/, "parts are never cached");
  const nm = new Response(null, { status: 304 });
  assert.equal(await withRange(req("bytes=0-1"), nm), nm);
  const nf = new Response("x", { status: 404 });
  assert.equal(await withRange(req("bytes=0-1"), nf), nf);
});

test("worker asks the asset store with a fresh request, cuts exact parts from memory; rejects POST", async () => {
  const seen: Request[] = [];
  const env = { ASSETS: { fetch: async (r: Request) => (seen.push(r), asset()) } };
  const r1 = new Request("https://sentiacoach.com/video/sentia-promo-wide-v4.mp4", {
    headers: { Range: "bytes=10-19", "If-None-Match": '"abc"', "Accept-Encoding": "br", "If-Range": '"abc"' },
  });
  const res = await worker.fetch(r1, env);
  assert.equal(res.status, 206);
  assert.equal(seen[0]!.headers.get("Range"), null);
  assert.equal(seen[0]!.headers.get("If-None-Match"), null, "no 304 from the store for a client's validator");
  assert.equal(seen[0]!.headers.get("Accept-Encoding"), null);
  assert.equal(res.headers.get("Content-Length"), "10");
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), bytes.slice(10, 20));
  // Second request: same isolate memory, no new store fetch; a bounded range near the start is whole.
  const r2 = await worker.fetch(new Request("https://sentiacoach.com/video/sentia-promo-wide-v4.mp4", { headers: { Range: "bytes=32-940" } }), env);
  assert.equal(seen.length, 1);
  assert.equal(r2.status, 206);
  assert.deepEqual(new Uint8Array(await r2.arrayBuffer()), bytes.slice(32, 941));
  const post = await worker.fetch(new Request("https://sentiacoach.com/video/x.mp4", { method: "POST" }), env);
  assert.equal(post.status, 405);
});

test("worker: older cut names answer with the current cut; 404 passes through and is not remembered", async () => {
  const seen: string[] = [];
  const env = {
    ASSETS: {
      fetch: async (r: Request) => {
        seen.push(new URL(r.url).pathname);
        return new URL(r.url).pathname.includes("missing") ? new Response("nf", { status: 404 }) : asset();
      },
    },
  };
  const old = await worker.fetch(new Request("https://sentiacoach.com/video/sentia-promo-vertical-v1.mp4", { headers: { Range: "bytes=0-1" } }), env);
  assert.equal(old.status, 206);
  assert.equal(seen.at(-1), CURRENT_VIDEO.vertical);
  const a = await worker.fetch(new Request("https://sentiacoach.com/video/missing.mp4"), env);
  const b = await worker.fetch(new Request("https://sentiacoach.com/video/missing.mp4"), env);
  assert.equal(a.status, 404);
  assert.equal(b.status, 404);
  assert.equal(seen.filter((p) => p === "/video/missing.mp4").length, 2);
  assert.equal(currentPath("/video/sentia-promo-wide-v2.mp4"), CURRENT_VIDEO.wide);
  assert.equal(currentPath("/video/sentia-promo-v3.en.vtt"), CURRENT_VIDEO.captions);
  assert.equal(currentPath("/video/other.mp4"), "/video/other.mp4");
});

test("worker's current cut matches the player's file names", () => {
  assert.equal(CURRENT_VIDEO.wide, PROMO.wide.src);
  assert.equal(CURRENT_VIDEO.vertical, PROMO.vertical.src);
  assert.equal(CURRENT_VIDEO.captions, PROMO.captions);
});

test("worker: /video/diag logs a clipped report and answers 204; GET is refused", async () => {
  const env = { ASSETS: { fetch: async () => asset() } };
  const logged: string[] = [];
  const orig = console.log;
  console.log = (m: string) => void logged.push(m);
  try {
    const ok = await worker.fetch(
      new Request("https://sentiacoach.com/video/diag", {
        method: "POST",
        headers: { "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.4 Mobile/15E148 Safari/604.1" },
        body: JSON.stringify({ event: "error", code: 4, message: "x".repeat(900), src: "a.mp4", secret: "nope" }),
      }),
      env,
    );
    assert.equal(ok.status, 204);
    const bad = await worker.fetch(new Request("https://sentiacoach.com/video/diag", { method: "POST", body: "{" }), env);
    assert.equal(bad.status, 400);
  } finally {
    console.log = orig;
  }
  const line = JSON.parse(logged[0]!) as Record<string, unknown>;
  assert.equal(line.kind, "promo-diag");
  assert.equal(line.browser, "iOS 18_7 Safari 27.4");
  assert.equal((line.message as string).length, 300);
  assert.equal(line.secret, undefined);
  const get = await worker.fetch(new Request("https://sentiacoach.com/video/diag"), env);
  assert.equal(get.status, 405);
});

test("worker: /video/diag also keeps the report in KV for 3 days (sw/el fields kept, nothing else)", async () => {
  const puts: { key: string; value: string; ttl?: number }[] = [];
  const env = {
    ASSETS: { fetch: async () => asset() },
    DIAG_KV: { put: async (key: string, value: string, o?: { expirationTtl?: number }) => void puts.push({ key, value, ttl: o?.expirationTtl }) },
  };
  const orig = console.log;
  console.log = () => undefined;
  try {
    const res = await worker.fetch(
      new Request("https://sentiacoach.com/video/diag", { method: "POST", body: JSON.stringify({ event: "error", code: 4, sw: true, el: "bare", ip: "1.2.3.4" }) }),
      env,
    );
    assert.equal(res.status, 204);
  } finally {
    console.log = orig;
  }
  assert.equal(puts.length, 1);
  assert.match(puts[0]!.key, /^sitediag:\d{4}-\d\d-\d\dT/);
  assert.equal(puts[0]!.ttl, 3 * 24 * 60 * 60);
  const v = JSON.parse(puts[0]!.value) as Record<string, unknown>;
  assert.equal(v.sw, true);
  assert.equal(v.el, "bare");
  assert.equal(v.ip, undefined);
});

test("If-Range: a matching strong ETag keeps the range, anything else gets the whole file", async () => {
  assert.equal(ifRangeAllows(null, '"abc"'), true);
  assert.equal(ifRangeAllows('"abc"', '"abc"'), true);
  assert.equal(ifRangeAllows('"old"', '"abc"'), false);
  assert.equal(ifRangeAllows('W/"abc"', '"abc"'), false);
  assert.equal(ifRangeAllows("Wed, 21 Oct 2015 07:28:00 GMT", '"abc"'), false);
  const data = bytes.slice().buffer;
  const stale = rangeResponse(new Request("https://sentiacoach.com/video/a.mp4", { headers: { Range: "bytes=0-1", "If-Range": '"old"' } }), data, { etag: '"abc"', type: null });
  assert.equal(stale.status, 200);
  assert.equal(stale.headers.get("Content-Length"), String(SIZE));
  const weak = rangeResponse(new Request("https://sentiacoach.com/video/a.mp4"), data, { etag: 'W/"abc"', type: null });
  assert.equal(weak.headers.get("ETag"), null, "a weak ETag is never sent with video");
});

test("browser labels stay coarse", () => {
  assert.equal(browserLabel("Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1"), "iOS 18_2 CriOS 131");
  assert.equal(browserLabel("AppleCoreMedia/1.0.0.22F76 (iPhone; U; CPU OS 18_5 like Mac OS X; en_us)"), "iOS 18_5 CoreMedia 1.0.0.22F76");
  assert.equal(browserLabel(null), "unknown");
});

test("content types for the video folder", () => {
  assert.equal(videoContentType("/video/a-v1.mp4"), "video/mp4");
  assert.equal(videoContentType("/video/a-v1.en.vtt"), "text/vtt; charset=utf-8");
  assert.equal(videoContentType("/video/readme.txt"), null);
});

test("site worker: every named export is a function or object (workerd refuses a number/string export at deploy)", () => {
  for (const [name, value] of Object.entries(siteWorkerModule)) {
    assert.ok(typeof value === "function" || (typeof value === "object" && value !== null), `${name} is ${typeof value}`);
  }
});
