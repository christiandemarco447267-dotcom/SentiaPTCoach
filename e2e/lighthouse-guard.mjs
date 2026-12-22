// Lighthouse speed guard for the static Pages build in ./out (CI job "Lighthouse speed guard").
//
//   npm run build:pages && npm install --no-save lighthouse@13 && node e2e/lighthouse-guard.mjs
//
// Serves ./out locally the way the Cloudflare edge does (brotli, 1-year cache on /_next/static), runs
// mobile Lighthouse (performance only, simulated throttling = PageSpeed Insights' settings) RUNS times
// per route (after one uncounted warm-up run) and fails when the MEDIAN score of any route is below MIN_SCORE.
// The Sentia API and third-party hosts are blocked so the score measures the site itself and doesn't
// depend on the network. Env: ROUTES (default /app/,/app/trade/), RUNS (3), MIN_SCORE (80),
// CHROME_PATH (Chrome/Chromium binary; chrome-launcher finds an installed Chrome otherwise),
// OUT (./out), REPORT (path for a JSON summary; also appended to $GITHUB_STEP_SUMMARY when set).
import http from "node:http";
import { appendFileSync, createReadStream, existsSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import lighthouse from "lighthouse";
import * as chromeLauncher from "chrome-launcher";

const OUT = path.resolve(process.env.OUT || "out");
const ROUTES = (process.env.ROUTES || "/app/,/app/trade/").split(",").map((r) => r.trim()).filter(Boolean);
const RUNS = Math.max(1, Number(process.env.RUNS || 3));
const MIN_SCORE = Number(process.env.MIN_SCORE || 80);
const BLOCK = ["*api.sentiacoach.com*", "*workers.dev*", "*googleapis.com*", "*gstatic.com*", "*google.com*", "*apple.com*", "*stripe.com*"];

if (!existsSync(path.join(OUT, "index.html"))) {
  console.error(`No static build at ${OUT}. Run "npm run build:pages" first.`);
  process.exit(2);
}

const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json",
  ".webmanifest": "application/manifest+json", ".png": "image/png", ".webp": "image/webp", ".jpg": "image/jpeg",
  ".svg": "image/svg+xml", ".ico": "image/x-icon", ".txt": "text/plain", ".woff2": "font/woff2", ".xml": "application/xml",
};

function resolveFile(urlPath) {
  let f = path.join(OUT, urlPath);
  if (!f.startsWith(OUT)) return null;
  if (existsSync(f) && statSync(f).isDirectory()) f = path.join(f, "index.html");
  else if (!existsSync(f) && existsSync(`${f}.html`)) f = `${f}.html`;
  return existsSync(f) ? f : null;
}

const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent(new URL(req.url, "http://x").pathname);
  const file = resolveFile(urlPath);
  if (!file) {
    res.writeHead(404, { "Content-Type": "text/html; charset=utf-8" });
    return res.end("not found");
  }
  const type = TYPES[path.extname(file)] || "application/octet-stream";
  const compress = /text|javascript|json|svg|xml|manifest/.test(type) && /\bbr\b/.test(req.headers["accept-encoding"] || "");
  res.writeHead(200, {
    "Content-Type": type,
    "Cache-Control": urlPath.startsWith("/_next/static/") ? "public, max-age=31536000, immutable" : "public, max-age=0, must-revalidate",
    ...(compress ? { "Content-Encoding": "br", Vary: "Accept-Encoding" } : {}),
  });
  const stream = createReadStream(file);
  (compress ? stream.pipe(zlib.createBrotliCompress({ params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } })) : stream).pipe(res);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

// A fixed free port (instead of Chrome's dynamic one) also works with chrome-headless-shell.
const debugPort = await new Promise((resolve) => {
  const probe = http.createServer().listen(0, "127.0.0.1", () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});
const chrome = await chromeLauncher.launch({
  port: debugPort,
  chromePath: process.env.CHROME_PATH || undefined,
  chromeFlags: ["--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage"],
});

const lhOptions = {
  port: chrome.port,
  output: "json",
  logLevel: "error",
  onlyCategories: ["performance"],
  formFactor: "mobile",
  screenEmulation: { mobile: true, width: 412, height: 823, deviceScaleFactor: 1.75, disabled: false },
  throttlingMethod: "simulate",
  blockedUrlPatterns: BLOCK,
};

const results = [];
let failed = false;
try {
  // One uncounted warm-up run: the first Lighthouse pass in a fresh Chrome is consistently slower
  // (cold V8 / disk caches) and would add noise to the first route's median.
  await lighthouse(`${origin}${ROUTES[0]}`, lhOptions);
  for (const route of ROUTES) {
    const runs = [];
    for (let i = 0; i < RUNS; i++) {
      const r = await lighthouse(`${origin}${route}`, lhOptions);
      const lhr = r.lhr;
      if (lhr.runtimeError) console.error(`${route} run ${i + 1}: ${lhr.runtimeError.code} ${lhr.runtimeError.message}`);
      const a = lhr.audits;
      const nv = (k) => Math.round(a[k]?.numericValue ?? NaN);
      runs.push({
        score: Math.round((lhr.categories.performance.score ?? 0) * 100),
        fcp: nv("first-contentful-paint"),
        lcp: nv("largest-contentful-paint"),
        tbt: nv("total-blocking-time"),
        cls: Number((a["cumulative-layout-shift"]?.numericValue ?? NaN).toFixed(3)),
        si: nv("speed-index"),
      });
      console.log(`${route} run ${i + 1}/${RUNS}: ${JSON.stringify(runs.at(-1))}`);
    }
    const sorted = [...runs].sort((x, y) => x.score - y.score);
    const median = sorted[Math.floor(sorted.length / 2)];
    const pass = median.score >= MIN_SCORE;
    if (!pass) failed = true;
    results.push({ route, median, scores: runs.map((x) => x.score), pass });
  }
} finally {
  await chrome.kill();
  server.close();
}

const lines = [
  `### Lighthouse speed guard (mobile, median of ${RUNS}, minimum ${MIN_SCORE})`,
  "",
  "| Route | Median | Runs | FCP ms | LCP ms | TBT ms | CLS | Result |",
  "|---|---|---|---|---|---|---|---|",
  ...results.map((r) => `| \`${r.route}\` | **${r.median.score}** | ${r.scores.join(", ")} | ${r.median.fcp} | ${r.median.lcp} | ${r.median.tbt} | ${r.median.cls} | ${r.pass ? "pass" : "FAIL"} |`),
  "",
];
console.log(lines.join("\n"));
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join("\n") + "\n");
if (process.env.REPORT) writeFileSync(process.env.REPORT, JSON.stringify(results, null, 2));
if (failed) {
  console.error(`Performance below ${MIN_SCORE} on: ${results.filter((r) => !r.pass).map((r) => r.route).join(", ")}`);
  process.exit(1);
}
