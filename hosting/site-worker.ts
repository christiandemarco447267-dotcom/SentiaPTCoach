// sentia-site Worker script. It runs ONLY for /video/* (assets.run_worker_first in hosting/wrangler.toml);
// every other page and file is still served straight from the asset store, free and unmetered.
// Job: answer byte-range requests for the promo videos (Safari needs 206 Partial Content to play them).
// Keeps and logs nothing.
import { withRange } from "./site-range";

type Env = { ASSETS: { fetch(request: Request): Promise<Response> } };

const worker = {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
    }
    // Ask the asset store for the whole file (it ignores Range anyway), then cut the requested part.
    const assetRequest = new Request(request.url, { method: "GET", headers: stripRange(request.headers) });
    const asset = await env.ASSETS.fetch(assetRequest);
    return withRange(request, asset);
  },
};

function stripRange(source: Headers): Headers {
  const h = new Headers(source);
  h.delete("Range");
  h.delete("If-Range");
  return h;
}

export default worker;
