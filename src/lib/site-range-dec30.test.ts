// Byte-range answers for /video/* on sentiacoach.com (hosting/site-range.ts, run by hosting/site-worker.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRange, sliceStream, videoContentType, withRange } from "../../hosting/site-range";
import worker from "../../hosting/site-worker";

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
  new Request("https://sentiacoach.com/video/sentia-promo-wide-v1.mp4", { method, headers: range ? { Range: range } : {} });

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

test("sliceStream returns exactly the requested bytes across chunk borders", async () => {
  for (const [s, e] of [[0, 0], [0, 1], [63, 64], [10, 500], [999, 999], [0, 999], [640, 703]] as const) {
    const out = new Uint8Array(await new Response(sliceStream(chunked(bytes, 64), s, e)).arrayBuffer());
    assert.deepEqual(out, bytes.slice(s, e + 1), `${s}-${e}`);
  }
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
  assert.match(full.headers.get("Cache-Control") ?? "", /immutable/);
  assert.equal((await full.arrayBuffer()).byteLength, SIZE);
  const past = await withRange(req("bytes=2000-"), asset());
  assert.equal(past.status, 416);
  assert.equal(past.headers.get("Content-Range"), "bytes */1000");
  const head = await withRange(req("bytes=0-99", "HEAD"), asset());
  assert.equal(head.status, 206);
  assert.equal(head.headers.get("Content-Length"), "100");
  assert.equal(head.body, null);
  const nm = new Response(null, { status: 304 });
  assert.equal(await withRange(req("bytes=0-1"), nm), nm);
  const nf = new Response("x", { status: 404 });
  assert.equal(await withRange(req("bytes=0-1"), nf), nf);
});

test("worker asks the asset store without Range and cuts the part itself; rejects POST", async () => {
  let seen: Request | null = null;
  const env = { ASSETS: { fetch: async (r: Request) => ((seen = r), asset()) } };
  const res = await worker.fetch(req("bytes=10-19"), env);
  assert.equal(res.status, 206);
  assert.equal(seen!.headers.get("Range"), null);
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), bytes.slice(10, 20));
  const post = await worker.fetch(new Request("https://sentiacoach.com/video/x.mp4", { method: "POST" }), env);
  assert.equal(post.status, 405);
});

test("content types for the video folder", () => {
  assert.equal(videoContentType("/video/a-v1.mp4"), "video/mp4");
  assert.equal(videoContentType("/video/a-v1.en.vtt"), "text/vtt; charset=utf-8");
  assert.equal(videoContentType("/video/readme.txt"), null);
});
