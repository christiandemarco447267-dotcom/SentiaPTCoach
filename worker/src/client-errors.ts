// App error reports (crashes and unhandled errors from the Sentia web/mobile app).
//   POST /client-error   anonymous report from the app (text/plain JSON body, no preflight)
//   GET  /admin/errors   owner only (Authorization: Bearer ADMIN_TOKEN): rolling summary
//
// Privacy: a report carries the error message and stack (scrubbed of emails, long numbers and
// token-like strings, URLs without query strings), the page path, the app release, a browser
// family derived here from the User-Agent, and at most an anonymous hashed account id. No IP is stored.
//
// Cost (Workers Free plan: ~1,000 KV writes/day): reports are counted in memory. KV is written only
//  - when an alert email goes out (an alert marker + the summary: 2 writes), at most once per error
//    signature per hour and at most ALERTS_PER_DAY times a day, and
//  - when an instance flushes its counts into the summary, at most once per FLUSH_EVERY_MS.
// A Cache API marker in front of the KV marker stops repeat alerts without a KV read in each data center.
import type { Env } from "./env";
import { errorJson, isAdmin, json, readJson } from "./http";
import { sendEmail, type OutgoingEmail } from "./mailer";
import { MemoryRateLimiter } from "./ratelimit";

export const ERROR_ALERT_TO_DEFAULT = "christian@sentiacoach.com";
export const ALERT_WINDOW_MS = 60 * 60_000;
export const ALERTS_PER_DAY = 25;
export const SUMMARY_WRITES_PER_DAY = 300;
export const FLUSH_EVERY_MS = 10 * 60_000;
export const SUMMARY_MAX_ITEMS = 40;
const SUMMARY_KEY = "err:summary";
const ALERT_KEY = (sig: string) => `err:alert:${sig}`;
const SUMMARY_KEEP_MS = 7 * 86_400_000;
const TEST_PREFIX = "SENTIA TEST";

export type ErrorKind = "error" | "unhandledrejection" | "boundary";
const KINDS: ErrorKind[] = ["error", "unhandledrejection", "boundary"];

export type ErrorReport = {
  kind: ErrorKind;
  message: string;
  stack: string;
  path: string;
  release: string;
  browser: string;
  account: string | null;
  test: boolean;
};

export type SummaryItem = {
  sig: string;
  kind: ErrorKind;
  message: string;
  top: string;
  path: string;
  release: string;
  browser: string;
  count: number;
  accounts: number;
  firstSeen: string;
  lastSeen: string;
  lastAlertAt: string | null;
};

export type ErrorSummary = {
  v: 1;
  day: string;
  alertsToday: number;
  writesToday: number;
  updatedAt: string;
  items: SummaryItem[];
};

// ---- scrubbing + validation ----------------------------------------------------------------

/** Remove anything that could identify a person or leak a secret. */
export function scrub(text: string): string {
  return text
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]")
    .replace(/(https?:\/\/[^\s?#)]+)[?#][^\s)]*/g, "$1")
    .replace(/\b(?:sk|rk|pk|whsec|re|Bearer)[_ -]?[A-Za-z0-9_-]{12,}/g, "[redacted]")
    .replace(/[A-Za-z0-9_-]{32,}/g, "[redacted]")
    .replace(/\d{6,}/g, "#");
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Browser family only (never the full User-Agent). */
export function browserFamily(ua: string | null): string {
  if (!ua) return "unknown";
  const os = /iPhone|iPad|iPod/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "macOS" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "other";
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /CriOS|Chrome\//.test(ua)
      ? "Chrome"
      : /FxiOS|Firefox\//.test(ua)
        ? "Firefox"
        : /Safari\//.test(ua)
          ? "Safari"
          : /AppleWebKit/.test(ua)
            ? "WebView"
            : "other";
  return `${browser} · ${os}`;
}

const NOISE = [/ResizeObserver loop/i, /^Script error\.?$/i, /extension:\/\//i, /^Load failed$/i, /AbortError/i, /The operation was aborted/i];

export function validateReport(body: unknown, ua: string | null): { ok: true; report: ErrorReport } | { ok: false; ignored?: boolean; error?: string } {
  if (!body || typeof body !== "object") return { ok: false, error: "Invalid report." };
  const b = body as Record<string, unknown>;
  const kind = KINDS.includes(b.kind as ErrorKind) ? (b.kind as ErrorKind) : null;
  const rawMessage = typeof b.message === "string" ? b.message.trim() : "";
  if (!kind || !rawMessage) return { ok: false, error: "Invalid report." };
  const rawStack = typeof b.stack === "string" ? b.stack : "";
  if (NOISE.some((re) => re.test(rawMessage)) || /extension:\/\//.test(rawStack)) return { ok: false, ignored: true };
  const message = clip(scrub(rawMessage.replace(/\s+/g, " ")), 300);
  const stack = clip(
    rawStack
      .split("\n")
      .map((l) => scrub(l.trim()))
      .filter(Boolean)
      .slice(0, 10)
      .join("\n"),
    1500,
  );
  const rawPath = typeof b.path === "string" ? b.path : "/";
  const path = /^\/[A-Za-z0-9/_.-]{0,99}$/.test(rawPath) ? rawPath : "/";
  const release = typeof b.release === "string" && /^[A-Za-z0-9._-]{1,40}$/.test(b.release) ? b.release : "";
  const account = typeof b.account === "string" && /^[a-f0-9]{8,32}$/.test(b.account) ? b.account : null;
  return {
    ok: true,
    report: { kind, message, stack, path, release, browser: browserFamily(ua), account, test: message.startsWith(TEST_PREFIX) },
  };
}

/** First stack frame that points into the app's code, without line/column and build hashes. */
export function topFrame(stack: string): string {
  const line = stack.split("\n").find((l) => /\/_next\/|\.js|\.tsx?/.test(l)) ?? stack.split("\n")[0] ?? "";
  return clip(
    line
      .replace(/^at\s+/, "")
      .replace(/:\d+(:\d+)?\)?$/g, "")
      .replace(/[-.][0-9a-f]{8,}(?=\.js)/g, "")
      .replace(/^https?:\/\/[^/]+/, "")
      .replace(/\(https?:\/\/[^/]+/, "("),
    160,
  );
}

async function sha(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest).slice(0, 8), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Same bug → same signature, whatever the numbers in the message or the build hash. */
export async function signature(r: Pick<ErrorReport, "kind" | "message" | "stack">): Promise<string> {
  const msg = r.message.replace(/\d+/g, "#").toLowerCase();
  return sha(`${r.kind}|${msg}|${topFrame(r.stack)}`);
}

// ---- per-instance state --------------------------------------------------------------------

type Pending = { item: Omit<SummaryItem, "count" | "accounts" | "lastAlertAt">; count: number; accounts: Set<string> };
const pending = new Map<string, Pending>();
const alertedAt = new Map<string, number>();
let lastFlush = 0;
const reportLimiter = new MemoryRateLimiter(10, 60_000);
const instanceLimiter = new MemoryRateLimiter(200, 60_000);

export function resetClientErrors() {
  pending.clear();
  alertedAt.clear();
  lastFlush = 0;
  (reportLimiter as unknown as { hits: Map<string, unknown> }).hits.clear();
  (instanceLimiter as unknown as { hits: Map<string, unknown> }).hits.clear();
}

// ---- Cache API marker (shared per data center; no-op on workers.dev and in tests) ----------

export type MarkerStore = { has(sig: string): Promise<boolean>; set(sig: string): Promise<void> };

export function cacheApiMarkers(origin: string): MarkerStore | undefined {
  const c = (globalThis as { caches?: { default?: Cache } }).caches?.default;
  if (!c) return undefined;
  const key = (sig: string) => `${origin}/__shared/err-alert/${sig}`;
  return {
    async has(sig) {
      try {
        return Boolean(await c.match(key(sig)));
      } catch {
        return false;
      }
    },
    async set(sig) {
      try {
        await c.put(key(sig), new Response("1", { headers: { "Cache-Control": `public, max-age=${ALERT_WINDOW_MS / 1000}` } }));
      } catch {
        // best effort
      }
    },
  };
}

let markerOverride: MarkerStore | undefined | null = null;
export function setMarkerStoreForTests(store: MarkerStore | undefined | null) {
  markerOverride = store;
}

// ---- summary -------------------------------------------------------------------------------

const today = (now: number) => new Date(now).toISOString().slice(0, 10);

export function emptySummary(now: number): ErrorSummary {
  return { v: 1, day: today(now), alertsToday: 0, writesToday: 0, updatedAt: new Date(now).toISOString(), items: [] };
}

async function readSummary(kv: KVNamespace, now: number): Promise<ErrorSummary> {
  try {
    const s = (await kv.get(SUMMARY_KEY, "json")) as ErrorSummary | null;
    if (!s || s.v !== 1 || !Array.isArray(s.items)) return emptySummary(now);
    if (s.day !== today(now)) return { ...s, day: today(now), alertsToday: 0, writesToday: 0 };
    return s;
  } catch {
    return emptySummary(now);
  }
}

/** Fold this instance's pending counts into a summary (pure). */
export function mergePending(summary: ErrorSummary, add: Pending[], now: number, alertSig?: string): ErrorSummary {
  const bySig = new Map(summary.items.map((i) => [i.sig, { ...i }]));
  for (const p of add) {
    const prev = bySig.get(p.item.sig);
    bySig.set(p.item.sig, {
      ...p.item,
      firstSeen: prev && prev.firstSeen < p.item.firstSeen ? prev.firstSeen : p.item.firstSeen,
      lastSeen: prev && prev.lastSeen > p.item.lastSeen ? prev.lastSeen : p.item.lastSeen,
      count: (prev?.count ?? 0) + p.count,
      accounts: Math.min(999, (prev?.accounts ?? 0) + p.accounts.size),
      lastAlertAt: prev?.lastAlertAt ?? null,
    });
  }
  if (alertSig) {
    const it = bySig.get(alertSig);
    if (it) it.lastAlertAt = new Date(now).toISOString();
  }
  const items = [...bySig.values()]
    .filter((i) => now - Date.parse(i.lastSeen) < SUMMARY_KEEP_MS)
    .sort((a, b) => (a.lastSeen < b.lastSeen ? 1 : -1))
    .slice(0, SUMMARY_MAX_ITEMS);
  return { ...summary, items, updatedAt: new Date(now).toISOString() };
}

async function flush(kv: KVNamespace, now: number, alertSig?: string, beforeWrite?: (s: ErrorSummary) => ErrorSummary): Promise<ErrorSummary | null> {
  let summary = await readSummary(kv, now);
  if (summary.writesToday >= SUMMARY_WRITES_PER_DAY && !alertSig) return null;
  const add = [...pending.values()];
  pending.clear();
  lastFlush = now;
  summary = mergePending(summary, add, now, alertSig);
  if (beforeWrite) summary = beforeWrite(summary);
  summary.writesToday += 1;
  await kv.put(SUMMARY_KEY, JSON.stringify(summary));
  return summary;
}

// ---- alert email ---------------------------------------------------------------------------

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
}

export function alertEmail(to: string, r: ErrorReport, sig: string, count: number, others: SummaryItem[], now: number): OutgoingEmail {
  const when = new Date(now).toLocaleString("en-US", { timeZone: "America/New_York", dateStyle: "medium", timeStyle: "short" }) + " ET";
  const subject = `[Sentia]${r.test ? " TEST ·" : ""} App error: ${clip(r.message, 80)}`;
  const otherLines = others.slice(0, 5).map((o) => `• ${clip(o.message, 90)} — ${o.count}× (last ${o.lastSeen.slice(0, 16).replace("T", " ")} UTC)`);
  const rows: [string, string][] = [
    ["What", r.message],
    ["Where", `${r.path} (${r.kind})`],
    ["Browser", r.browser],
    ["Release", r.release || "unknown"],
    ["Seen", `${count}× so far (this instance)`],
    ["Signature", sig],
    ["When", when],
  ];
  const text = [
    r.test ? "TEST alert: this checks the error-alert path. No action needed." : "The Sentia app reported an error.",
    "",
    ...rows.map(([k, v]) => `${k}: ${v}`),
    "",
    "Stack (scrubbed):",
    r.stack || "(none)",
    "",
    otherLines.length ? "Other errors in the last 7 days:" : "No other errors recorded in the last 7 days.",
    ...otherLines,
    "",
    "You get at most one email per error per hour. Full list: GET https://api.sentiacoach.com/admin/errors (admin token).",
  ].join("\n");
  const html = `<!doctype html><html><body style="font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#1f1b2e;background:#f4f2fb;padding:16px;">
<div style="max-width:560px;margin:0 auto;background:#fff;border-radius:12px;overflow:hidden;">
<div style="background:#7c3aed;color:#fff;padding:14px 20px;font-weight:700;font-size:18px;">Sentia${r.test ? " · TEST" : ""} · app error</div>
<div style="padding:18px 20px;">
<p style="margin:0 0 12px;">${r.test ? "TEST alert: this checks the error-alert path. No action needed." : "The Sentia app reported an error."}</p>
<table style="border-collapse:collapse;font-size:14px;">${rows.map(([k, v]) => `<tr><td style="padding:3px 12px 3px 0;color:#6b6480;vertical-align:top;">${k}</td><td style="padding:3px 0;">${escapeHtml(v)}</td></tr>`).join("")}</table>
<p style="margin:14px 0 4px;color:#6b6480;font-size:13px;">Stack (scrubbed)</p>
<pre style="white-space:pre-wrap;font-size:12px;background:#f6f5fb;padding:10px;border-radius:8px;margin:0;">${escapeHtml(r.stack || "(none)")}</pre>
${otherLines.length ? `<p style="margin:14px 0 4px;color:#6b6480;font-size:13px;">Other errors in the last 7 days</p><p style="margin:0;font-size:13px;">${otherLines.map(escapeHtml).join("<br>")}</p>` : ""}
<p style="margin:16px 0 0;color:#6b6480;font-size:12px;">At most one email per error per hour. Full list: GET /admin/errors on api.sentiacoach.com (admin token).</p>
</div></div></body></html>`;
  return { to, subject, html, text };
}

// ---- processing ----------------------------------------------------------------------------

/** Count a report, and send an alert when this signature hasn't alerted in the last hour. */
export async function processReport(env: Env, r: ErrorReport, now: number, origin: string, f: typeof fetch = fetch): Promise<{ sig: string; alerted: boolean }> {
  const sig = await signature(r);
  const iso = new Date(now).toISOString();
  const p = pending.get(sig) ?? {
    item: { sig, kind: r.kind, message: r.message, top: topFrame(r.stack), path: r.path, release: r.release, browser: r.browser, firstSeen: iso, lastSeen: iso },
    count: 0,
    accounts: new Set<string>(),
  };
  p.count += 1;
  p.item.lastSeen = iso;
  p.item.path = r.path;
  p.item.browser = r.browser;
  if (r.release) p.item.release = r.release;
  if (r.account && p.accounts.size < 50) p.accounts.add(r.account);
  pending.set(sig, p);
  const count = p.count;

  const kv = env.SENTIA_KV;
  if (!kv) return { sig, alerted: false };

  // Alert once per signature per hour: memory → Cache API marker → KV marker.
  const last = alertedAt.get(sig) ?? 0;
  let alerted = false;
  if (now - last >= ALERT_WINDOW_MS) {
    const markers = markerOverride === null ? cacheApiMarkers(origin) : markerOverride;
    const marked = (await markers?.has(sig)) || Boolean(await kv.get(ALERT_KEY(sig)));
    if (marked) {
      alertedAt.set(sig, now);
    } else {
      const summary = await readSummary(kv, now);
      if (summary.alertsToday < ALERTS_PER_DAY && env.RESEND_API_KEY) {
        alertedAt.set(sig, now);
        await kv.put(ALERT_KEY(sig), "1", { expirationTtl: ALERT_WINDOW_MS / 1000 });
        await markers?.set(sig);
        const others = summary.items.filter((i) => i.sig !== sig);
        const to = (env.ERROR_ALERT_TO ?? "").trim() || ERROR_ALERT_TO_DEFAULT;
        alerted = await sendEmail(env, alertEmail(to, r, sig, count, others, now), f);
        await flush(kv, now, sig, (s) => ({ ...s, alertsToday: s.alertsToday + (alerted ? 1 : 0) }));
        return { sig, alerted };
      }
    }
  }
  if (now - lastFlush >= FLUSH_EVERY_MS) await flush(kv, now);
  return { sig, alerted };
}

type RouteInput = {
  request: Request;
  env: Env;
  path: string;
  cors: Record<string, string>;
  ip: string;
  now: number;
  url: URL;
  ctx: Pick<ExecutionContext, "waitUntil">;
  f: typeof fetch;
};

export async function handleClientErrorRoute({ request, env, path, cors, ip, now, url, ctx, f }: RouteInput): Promise<Response | null> {
  if (path === "/client-error" && request.method === "POST") {
    if (!reportLimiter.check(ip, now).ok || !instanceLimiter.check("all", now).ok) return errorJson(429, "Too many reports.", cors);
    const parsed = validateReport(await readJson(request, 8000), request.headers.get("User-Agent"));
    if (!parsed.ok) return parsed.ignored ? json({ ok: true, ignored: true }, 202, cors) : errorJson(400, parsed.error ?? "Invalid report.", cors);
    ctx.waitUntil(processReport(env, parsed.report, now, url.origin, f).catch(() => undefined));
    return json({ ok: true }, 202, cors);
  }
  if (path === "/admin/errors" && request.method === "GET") {
    if (!isAdmin(request, env)) return errorJson(401, "Unauthorized.", cors);
    const stored = env.SENTIA_KV ? await readSummary(env.SENTIA_KV, now) : emptySummary(now);
    // Include this instance's not-yet-flushed counts (read-only; nothing is written here).
    const view = mergePending(stored, [...pending.values()], now);
    const dayAgo = now - 86_400_000;
    const last24h = view.items.filter((i) => Date.parse(i.lastSeen) >= dayAgo);
    return json(
      {
        ok: true,
        asOf: new Date(now).toISOString(),
        last24h: { signatures: last24h.length, reports: last24h.reduce((n, i) => n + i.count, 0) },
        alertsToday: view.alertsToday,
        alertTo: (env.ERROR_ALERT_TO ?? "").trim() || ERROR_ALERT_TO_DEFAULT,
        emailConfigured: Boolean(env.RESEND_API_KEY),
        items: view.items,
      },
      200,
      { ...cors, "Cache-Control": "no-store" },
    );
  }
  return null;
}
