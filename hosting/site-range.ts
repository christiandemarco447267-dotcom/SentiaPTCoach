// Byte-range answers for the promo videos (Cloudflare Workers static assets ignore `Range` and always
// return 200 with the whole file; Safari / iPhone won't play a video served that way).
// Pure helpers, shared by hosting/site-worker.ts and its unit test (src/lib/site-range-dec30.test.ts).

export type ByteRange = { start: number; end: number };

/**
 * Parses a single `Range: bytes=…` header against a file of `size` bytes.
 * - `null`: no usable Range (absent, not bytes, several ranges, malformed) → send the whole file (200).
 * - `"unsatisfiable"`: a valid range that starts past the end → 416.
 * - `{ start, end }`: inclusive byte offsets, clamped to the file.
 */
export function parseRange(header: string | null, size: number): ByteRange | "unsatisfiable" | null {
  if (!header || !Number.isFinite(size) || size < 0) return null;
  const m = /^\s*bytes\s*=\s*(\d*)\s*-\s*(\d*)\s*$/i.exec(header);
  if (!m) return null; // several ranges ("0-1,5-6") or junk: whole file, which HTTP allows
  const a = m[1] ?? "";
  const b = m[2] ?? "";
  if (a === "" && b === "") return null;
  if (a === "") {
    // Suffix range: the last N bytes.
    const n = Number(b);
    if (!Number.isSafeInteger(n)) return null;
    if (n === 0 || size === 0) return "unsatisfiable";
    return { start: Math.max(0, size - n), end: size - 1 };
  }
  const start = Number(a);
  if (!Number.isSafeInteger(start)) return null;
  if (start >= size) return "unsatisfiable";
  let end = b === "" ? size - 1 : Number(b);
  if (!Number.isSafeInteger(end)) return null;
  if (end < start) return null; // invalid → ignore the header
  end = Math.min(end, size - 1);
  return { start, end };
}

/** A stream that passes through only bytes [start, end] (inclusive) of the source stream. */
export function sliceStream(source: ReadableStream<Uint8Array>, start: number, end: number): ReadableStream<Uint8Array> {
  let offset = 0;
  const reader = source.getReader();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          return;
        }
        const chunkStart = offset;
        offset += value.byteLength;
        if (offset <= start) continue; // still before the range
        const from = Math.max(0, start - chunkStart);
        const to = Math.min(value.byteLength, end + 1 - chunkStart);
        if (to > from) controller.enqueue(value.subarray(from, to));
        if (chunkStart + to >= end + 1) {
          controller.close();
          reader.cancel().catch(() => {});
        }
        return;
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
}

const TYPES: Record<string, string> = { mp4: "video/mp4", webm: "video/webm", vtt: "text/vtt; charset=utf-8" };

/** Content type by file extension for the /video/ folder (the asset store's guess is kept otherwise). */
export function videoContentType(pathname: string): string | null {
  const ext = pathname.split(".").pop()?.toLowerCase() ?? "";
  return TYPES[ext] ?? null;
}

/**
 * Turns the asset store's answer for a /video/ file into a range-aware one: 206 + Content-Range for a
 * single satisfiable range, 416 past the end, otherwise the whole file with `Accept-Ranges: bytes`.
 * Anything that isn't a plain 200 (304, 404…) is passed through untouched.
 */
export async function withRange(request: Request, asset: Response): Promise<Response> {
  if (asset.status !== 200) return asset;
  const url = new URL(request.url);
  const headers = new Headers(asset.headers);
  const type = videoContentType(url.pathname);
  if (type) headers.set("Content-Type", type);
  headers.set("Accept-Ranges", "bytes");
  headers.set("X-Content-Type-Options", "nosniff");
  // File names carry a version (…-v1.mp4): a new cut gets a new name, so a long cache is safe.
  headers.set("Cache-Control", "public, max-age=31536000, immutable");
  headers.delete("Content-Encoding");

  let size = Number(asset.headers.get("Content-Length") ?? NaN);
  let body: ReadableStream<Uint8Array> | null = asset.body;
  let buffer: ArrayBuffer | null = null;
  if (!Number.isSafeInteger(size) || size < 0) {
    buffer = await asset.arrayBuffer();
    size = buffer.byteLength;
    body = null;
  }
  const head = request.method === "HEAD";
  const range = parseRange(request.headers.get("Range"), size);

  if (range === "unsatisfiable") {
    if (body) body.cancel().catch(() => {});
    headers.set("Content-Range", `bytes */${size}`);
    headers.set("Content-Length", "0");
    return new Response(null, { status: 416, headers });
  }
  if (range === null) {
    headers.set("Content-Length", String(size));
    if (head) {
      if (body) body.cancel().catch(() => {});
      return new Response(null, { status: 200, headers });
    }
    return new Response(buffer ?? body, { status: 200, headers });
  }
  const length = range.end - range.start + 1;
  headers.set("Content-Range", `bytes ${range.start}-${range.end}/${size}`);
  headers.set("Content-Length", String(length));
  if (head) {
    if (body) body.cancel().catch(() => {});
    return new Response(null, { status: 206, headers });
  }
  const part = buffer ? buffer.slice(range.start, range.end + 1) : body ? sliceStream(body, range.start, range.end) : null;
  return new Response(part, { status: 206, headers });
}
