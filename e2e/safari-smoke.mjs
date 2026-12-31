// iPhone Safari (WebKit) smoke test for the static Pages build in ./out.
//
//   npm run build:pages && npx playwright install --with-deps webkit && node e2e/safari-smoke.mjs
//
// The build is served as https://sentiacoach.com through Playwright request routing, with the
// same Content-Security-Policy the Cloudflare edge sends, and the Sentia API is stubbed (fixed
// quotes, signed out), so the run is deterministic and needs no secrets or network.
// Checks, on an emulated iPhone: /, /app/, /app/trade/, /app/portfolio/, /app/coach/ load with
// 0 console errors, 0 uncaught errors and 0 CSP violations; the signed-out card shows on a
// device that used an account; a paper trade survives a reload (local storage).
// BROWSER=chromium runs the same checks in Chromium. SHOTS=<dir> saves 390px screenshots.
import { readFileSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { webkit, chromium, devices } from "playwright";

const OUT = path.resolve(process.env.OUT || "out");
const SHOTS = process.env.SHOTS ? path.resolve(process.env.SHOTS) : "";
const BROWSER = process.env.BROWSER === "chromium" ? "chromium" : "webkit";
const ORIGIN = "https://sentiacoach.com";
const API = "https://api.sentiacoach.com";
const ROUTES = ["/", "/app/", "/app/trade/", "/app/portfolio/", "/app/coach/"];

// Mirrors the CSP set at the Cloudflare edge (Dec 2026). No 'unsafe-eval'.
const CSP = process.env.CSP || [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://www.google.com https://www.gstatic.com https://apis.google.com https://accounts.google.com https://appleid.cdn-apple.com",
  "style-src 'self' 'unsafe-inline' https://accounts.google.com",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "connect-src 'self' https://api.sentiacoach.com https://sentia-api.sentiacoach.workers.dev https://*.googleapis.com https://*.firebaseio.com wss://*.firebaseio.com https://*.firebaseapp.com https://www.google.com https://accounts.google.com",
  "frame-src 'self' https://*.firebaseapp.com https://www.google.com https://recaptcha.google.com https://accounts.google.com https://appleid.apple.com",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "object-src 'none'",
  "form-action 'self' https://checkout.stripe.com https://billing.stripe.com",
  "worker-src 'self'",
  "manifest-src 'self'",
  "upgrade-insecure-requests",
].join("; ");

if (!existsSync(path.join(OUT, "index.html"))) {
  console.error(`No static build at ${OUT}. Run "npm run build:pages" first.`);
  process.exit(2);
}
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "application/javascript", ".css": "text/css", ".json": "application/json",
  ".txt": "text/plain", ".woff2": "font/woff2", ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml",
  ".ico": "image/x-icon", ".webmanifest": "application/manifest+json", ".xml": "application/xml",
};

function serveSite(route) {
  const url = new URL(route.request().url());
  let file = path.join(OUT, decodeURIComponent(url.pathname));
  if (!file.startsWith(OUT)) return route.fulfill({ status: 403, body: "forbidden" });
  if (url.pathname.endsWith("/")) file = path.join(file, "index.html");
  else if (!existsSync(file) && existsSync(`${file}.html`)) file = `${file}.html`;
  else if (!existsSync(file) && existsSync(path.join(file, "index.html"))) file = path.join(file, "index.html");
  if (!existsSync(file)) return route.fulfill({ status: 404, contentType: "text/html", body: readFileSync(path.join(OUT, "404.html")) });
  const type = MIME[path.extname(file)] || "application/octet-stream";
  const headers = { "content-type": type };
  if (type.startsWith("text/html")) headers["content-security-policy"] = CSP;
  return route.fulfill({ status: 200, headers, body: readFileSync(file) });
}

// Signed-out API: fixed quotes, everything account-related answers 401.
function serveApi(route) {
  const req = route.request();
  const url = new URL(req.url());
  const cors = {
    "access-control-allow-origin": ORIGIN,
    "access-control-allow-headers": "Content-Type, Authorization",
    "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
    "content-type": "application/json",
  };
  const json = (status, body) => route.fulfill({ status, headers: cors, body: JSON.stringify(body) });
  if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
  if (url.pathname === "/quote") {
    const now = new Date().toISOString();
    const symbols = (url.searchParams.get("symbols") || "").split(",").filter(Boolean);
    const quotes = symbols.map((symbol) => {
      const base = 50 + ([...symbol].reduce((n, c) => n + c.charCodeAt(0), 0) % 400);
      return { symbol, price: base * 1.01, previousClose: base, timestamp: now, source: "finnhub" };
    });
    return json(200, { quotes, marketState: "closed", asOf: now });
  }
  if (url.pathname === "/health") return json(200, { ok: true });
  if (url.pathname.startsWith("/auth/") || url.pathname.startsWith("/account/")) return json(401, { error: "Signed out" });
  return json(200, {});
}

const results = [];
const check = (label, ok, detail = "") => {
  results.push({ label, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${label}${detail ? ` (${detail})` : ""}`);
};

const browser = await (BROWSER === "webkit" ? webkit : chromium).launch();

async function newPage() {
  // Service workers are blocked: requests a worker makes skip Playwright's routing, so the
  // worker would fetch the live site instead of ./out. (public/sw.js has its own unit tests.)
  const context = await browser.newContext({
    ...devices["iPhone 13"],
    timezoneId: "America/New_York",
    locale: "en-US",
    serviceWorkers: "block",
  });
  await context.addInitScript(() => {
    window.__csp = [];
    document.addEventListener("securitypolicyviolation", (e) => window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  await context.route(`${ORIGIN}/**`, serveSite);
  await context.route(`${API}/**`, serveApi);
  const page = await context.newPage();
  const errors = [];
  // WebKit reports a Next.js prefetch that our own reload/goto cancels mid-flight as an uncaught
  // "… due to access control checks" error (Next 16.5; seen intermittently in CI). Kinds of prefetch:
  // - the output: "export" route probe, a plain `HEAD /signin/?next=…` (failed PR #141's run on Dec 30,
  //   2026, reproduced by holding that HEAD and reloading);
  // - the segment prefetches `GET /<route>/__next.<segment>.txt?…&_rsc=…` (headers rsc: 1,
  //   next-router-prefetch: 1, next-router-segment-prefetch), e.g. "/sentiacoach.com/signin/
  //   __next._tree.txt?_rsc=… due to access control checks." (main CI, Dec 31, 2026, after PR #146).
  //   WebKit can cancel a segment GET before it reaches the network (no request event; reproduced
  //   locally, Dec 31), so such a message also counts when Next's route probe/prefetch for that same
  //   route was sent: Next fetches <route>/__next.*.txt only after it.
  // Next catches these itself; nothing breaks for users. They are dropped only while the test itself
  // is navigating (page.navigate), only for this exact origin, and only when the page really sent that
  // prefetch (same path, and the same query or _rsc value when the message carries one) or, for a
  // segment file, that route's probe (same query apart from _rsc); any other error still fails the run.
  const prefetches = new Map(); // `${host}${pathname}` → Set of the query strings it was requested with
  const SEGMENT_DATA = /\/__next\.[^/]+\.txt$/;
  context.on("request", (r) => {
    if (r.resourceType() !== "fetch") return;
    const url = new URL(r.url());
    if (url.origin !== ORIGIN) return;
    const h = r.headers();
    const prefetch = r.method() === "HEAD" || h["next-router-prefetch"] || h["next-router-segment-prefetch"]
      || (h.rsc === "1" && SEGMENT_DATA.test(url.pathname));
    if (!prefetch) return;
    const key = `${url.host}${url.pathname}`;
    if (!prefetches.has(key)) prefetches.set(key, new Set());
    prefetches.get(key).add(url.search);
  });
  // WebKit names the URL either in full or without the scheme ("/sentiacoach.com/…"), with or
  // without the query string.
  const isRequestedPrefetch = (msg) => {
    const m = /(\S+) due to access control checks\.?\s*$/.exec(msg);
    if (!m) return false;
    let url;
    try {
      url = new URL(/^https?:\/\//.test(m[1]) ? m[1] : `https://${m[1].replace(/^\/+/, "")}`);
    } catch {
      return false;
    }
    if (url.origin !== ORIGIN) return false;
    const rsc = url.searchParams.get("_rsc");
    const sent = prefetches.get(`${url.host}${url.pathname}`);
    if (sent && (!url.search || [...sent].some((q) => q === url.search || (rsc && new URLSearchParams(q).get("_rsc") === rsc)))) return true;
    // A segment file cancelled before it was sent: its route's probe must have been sent.
    if (!rsc || !SEGMENT_DATA.test(url.pathname)) return false;
    const probes = prefetches.get(`${url.host}${url.pathname.replace(SEGMENT_DATA, "/")}`);
    const withoutRsc = (search) => { const q = new URLSearchParams(search); q.delete("_rsc"); return q.toString(); };
    return !!probes && [...probes].some((q) => withoutRsc(q) === withoutRsc(url.search));
  };
  let navigating = false;
  page.navigate = async (fn) => {
    await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => {});
    navigating = true;
    try { return await fn(); } finally { await page.waitForTimeout(300); navigating = false; }
  };
  const cancelledPrefetch = (msg) => navigating && isRequestedPrefetch(msg);
  page.on("console", (m) => {
    if (m.type() === "error" && !cancelledPrefetch(m.text())) errors.push(`console: ${m.text().slice(0, 300)}`);
  });
  page.on("pageerror", (e) => { if (!cancelledPrefetch(e.message)) errors.push(`pageerror: ${e.message.slice(0, 300)}`); });
  page.on("crash", () => errors.push("page crashed"));
  return { context, page, errors };
}

const bodyText = async (page) => (await page.evaluate(() => document.body.innerText)).replace(/\s+/g, " ");
const settle = async (page) => {
  await page.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => {});
  // Wait out the "Loading… / Checking your account…" shell.
  await page.waitForFunction(() => !/Checking your account/.test(document.body.innerText), null, { timeout: 20_000 }).catch(() => {});
  await page.waitForTimeout(1500);
};
async function closeDialogs(page) {
  // Dec 29, 2026: the bottom "Help improve Sentia?" usage-stats card is fixed over the lower screen and can sit on
  // top of the Buy button once the Trade page is long enough; answer it like a user would.
  const pilot = page.locator('.pilot-card[aria-label="Usage statistics"]').getByRole("button", { name: /No thanks/i });
  if (await pilot.count()) {
    await pilot.first().click().catch(() => {});
    await page.waitForTimeout(400);
  }
  for (let i = 0; i < 5; i += 1) {
    const dialog = page.locator(".modal-overlay");
    if (!(await dialog.count()) || !(await dialog.first().isVisible().catch(() => false))) return;
    const button = dialog.getByRole("button", { name: /Skip|Not now|Close|Later|Done|Got it|No thanks|Keep sample/i });
    if (await button.count()) await button.first().click().catch(() => {});
    else await page.keyboard.press("Escape");
    await page.waitForTimeout(400);
  }
}

// 1. Each route loads cleanly.
{
  const { context, page, errors } = await newPage();
  for (const route of ROUTES) {
    errors.length = 0;
    // page.navigate: going to the next route cancels the last page's prefetches (see above).
    const res = await page.navigate(() => page.goto(ORIGIN + route, { waitUntil: "load", timeout: 30_000 }));
    await settle(page);
    const text = await bodyText(page);
    const csp = await page.evaluate(() => window.__csp);
    check(`${route} loads`, !!res && res.ok() && text.length > 40 && !/Application error|Something went wrong/i.test(text), text.slice(0, 80));
    check(`${route} has 0 console errors`, errors.length === 0, errors.join(" | "));
    check(`${route} has 0 CSP violations`, csp.length === 0, csp.join(" | "));
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${BROWSER}${route.replace(/\//g, "_")}.png`) });
  }
  await context.close();
}

// 2. Signed-out card on a device that used an account before (fresh visit, no demo started).
{
  const { context, page, errors } = await newPage();
  await context.addInitScript(() => localStorage.setItem("sentia.knownAccount", "1"));
  await page.goto(`${ORIGIN}/app/`, { waitUntil: "load" });
  await settle(page);
  check("signed-out card shows on a device that used an account", /signed out on this device/i.test(await bodyText(page)));
  check("signed-out card has 0 console errors", errors.length === 0, errors.join(" | "));
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${BROWSER}_signed-out.png`) });
  await context.close();
}

// 3. A paper trade survives a reload (local storage).
{
  const { context, page, errors } = await newPage();
  await page.goto(`${ORIGIN}/app/trade/`, { waitUntil: "load" });
  await settle(page);
  await closeDialogs(page);
  // Skip the 3 pre-trade questions so a plain market buy goes straight through.
  await page.evaluate(() => {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith("sentia.state")) continue;
      try {
        const raw = JSON.parse(localStorage.getItem(key));
        const state = raw && raw.state ? raw.state : raw;
        if (state && state.settings) {
          state.settings.preTradeChecklist = false;
          localStorage.setItem(key, JSON.stringify(raw));
        }
      } catch {}
    }
  });
  await page.navigate(() => page.reload({ waitUntil: "load" }));
  await settle(page);
  await closeDialogs(page);
  await page.waitForTimeout(1500);
  await closeDialogs(page);
  await page.fill("#symbol", "SPY");
  await page.waitForTimeout(1200);
  const useIt = page.getByRole("button", { name: /use it/i });
  if (await useIt.count()) await useIt.first().click().catch(() => {});
  await page.fill("#shares", "3");
  await closeDialogs(page);
  const spyBefore = await page.evaluate(() => /"symbol":\s*"SPY"/.test(localStorage.getItem("sentia.state.v2") || ""));
  check("no SPY position before the trade", !spyBefore);
  await page.getByRole("button", { name: "Buy shares" }).click({ timeout: 10_000 });
  await page.waitForTimeout(1500);
  const status = (await page.locator(".form-error, .form-ok").allInnerTexts().catch(() => [])).join(" / ");
  const saved = async () =>
    page.evaluate(() =>
      Object.keys(localStorage)
        .filter((k) => k.startsWith("sentia.state"))
        .some((k) => /"symbol":\s*"SPY"/.test(localStorage.getItem(k) || "")),
    );
  check("paper trade saved to local storage", await saved(), status);
  await page.navigate(() => page.reload({ waitUntil: "load" }));
  await settle(page);
  check("paper trade still saved after reload", await saved());
  await page.navigate(() => page.goto(`${ORIGIN}/app/portfolio/`, { waitUntil: "load" }));
  await settle(page);
  await closeDialogs(page);
  check("SPY shows in the portfolio after reload", /SPY/.test(await bodyText(page)));
  check("trade flow has 0 console errors", errors.length === 0, errors.join(" | "));
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${BROWSER}_trade-persisted.png`) });
  await context.close();
}

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${BROWSER}: ${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
