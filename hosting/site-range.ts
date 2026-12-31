// Byte-range answers for the promo videos (Cloudflare Workers static assets ignore `Range` and always
// return 200 with the whole file; Safari / iPhone won't play a video served that way).
// Pure helpers, shared by hosting/site-worker.ts and its unit test (src/lib/site-range-dec30.test.ts).
// Dec 31, 2026: answers are cut from the file's bytes in memory (exact Content-Length, no streaming slice),
// parts are never cached, the whole file is never compressed, and If-Range is honoured.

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

const TYPES: Record<string, string> = { mp4: "video/mp4", webm: "video/webm", vtt: "text/vtt; charset=utf-8" };

/** Content type by file extension for the /video/ folder (the asset store's guess is kept otherwise). */
export function videoContentType(pathname: string): string | null {
  const ext = pathname.split(".").pop()?.toLowerCase() ?? "";
  return TYPES[ext] ?? null;
}

/** Cache-Control for the whole file (200): a day, and `no-transform` so Cloudflare never compresses an mp4
 * (Dec 31, 2026: the edge was sending a plain GET as `Content-Encoding: br` with a weak ETag and no Accept-Ranges). */
export const FULL_CACHE_CONTROL = "public, max-age=86400, no-transform";
/** Cache-Control for a part (206): never stored. A cache that keeps a 2-byte probe and hands it back for a later,
 * bigger range breaks Apple's player, which treats a short answer as the end of the data. */
export const PART_CACHE_CONTROL = "no-store, no-transform";

/**
 * If-Range: the client only wants the part when the file is still the one it saw. A strong ETag that matches
 * (or no If-Range at all) keeps the range; anything else (another ETag, a date, a weak tag) gets the whole file.
 */
export function ifRangeAllows(ifRange: string | null, etag: string | null): boolean {
  if (ifRange === null || ifRange.trim() === "") return true;
  const v = ifRange.trim();
  if (!etag || v.startsWith("W/") || etag.startsWith("W/")) return false;
  return v === etag;
}

/**
 * Turns the bytes of a /video/ file into a range-aware answer: 206 + Content-Range for a single satisfiable
 * range, 416 past the end, otherwise the whole file with `Accept-Ranges: bytes`. The body is always a fixed
 * slice of `data`, so Content-Length is exact (Apple's player gives up on a part that ends early).
 */
export function rangeResponse(request: Request, data: ArrayBuffer, meta: { etag: string | null; type: string | null; base?: Headers }): Response {
  const url = new URL(request.url);
  const headers = new Headers(meta.base);
  for (const h of ["Content-Encoding", "Content-Length", "Content-Range", "Transfer-Encoding", "Cache-Control", "Last-Modified", "Vary"]) headers.delete(h);
  const type = videoContentType(url.pathname) ?? meta.type;
  if (type) headers.set("Content-Type", type);
  if (meta.etag && !meta.etag.startsWith("W/")) headers.set("ETag", meta.etag);
  else headers.delete("ETag");
  headers.set("Accept-Ranges", "bytes");
  headers.set("X-Content-Type-Options", "nosniff");
  const size = data.byteLength;
  const head = request.method === "HEAD";
  const wanted = ifRangeAllows(request.headers.get("If-Range"), meta.etag) ? request.headers.get("Range") : null;
  const range = parseRange(wanted, size);
  if (range === "unsatisfiable") {
    headers.set("Cache-Control", PART_CACHE_CONTROL);
    headers.set("Content-Range", `bytes */${size}`);
    headers.set("Content-Length", "0");
    return new Response(null, { status: 416, headers });
  }
  if (range === null) {
    headers.set("Cache-Control", FULL_CACHE_CONTROL);
    headers.set("Content-Length", String(size));
    return new Response(head ? null : data, { status: 200, headers });
  }
  headers.set("Cache-Control", PART_CACHE_CONTROL);
  headers.set("Content-Range", `bytes ${range.start}-${range.end}/${size}`);
  headers.set("Content-Length", String(range.end - range.start + 1));
  // A view, not a copy: the file's bytes stay shared and read-only.
  return new Response(head ? null : new Uint8Array(data, range.start, range.end - range.start + 1), { status: 206, headers });
}

/**
 * Turns the asset store's answer for a /video/ file into a range-aware one (see rangeResponse).
 * Anything that isn't a plain 200 (304, 404…) is passed through untouched.
 */
export async function withRange(request: Request, asset: Response): Promise<Response> {
  if (asset.status !== 200) return asset;
  const data = await asset.arrayBuffer();
  return rangeResponse(request, data, { etag: asset.headers.get("ETag"), type: asset.headers.get("Content-Type"), base: asset.headers });
}
