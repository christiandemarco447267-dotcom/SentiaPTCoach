// Uptime alerts (Dec 28, 2026). Every 5 minutes the cron checks the public site, the app page and this
// API's /health from the outside (fetch goes through the public internet: wrangler.toml
// `global_fetch_strictly_public`, so the site Worker's route answers, not the old GitHub Pages origin).
//
//   2 failed checks in a row  → one "Sentia DOWN" email (Resend) to UPTIME_ALERT_TO
//   the first pass after that → one "Sentia recovered" email
//   still down                → nothing more (no repeat emails)
//
// State lives in one KV key and is written only when something changes (a new failure, an alert,
// a recovery), so a healthy day costs one KV read per run and no writes (Workers Free: 1,000 writes/day).
// Owner test: POST /admin/uptime/test (Bearer ADMIN_TOKEN) runs the checks and emails a "SENTIA TEST"
// copy without touching the state. GET /admin/uptime shows the state and a fresh check.
// A second watcher outside Cloudflare (.github/workflows/uptime.yml) checks /health in case this
// Worker itself is down (then its cron can't run either).
import type { Env } from "./env";
import { corsHeaders, errorJson, isAdmin, json } from "./http";
import { sendEmail } from "./mailer";

export const UPTIME_CRON = "*/5 * * * *";
export const UPTIME_KEY = "uptime:state";
/** Consecutive failures before the DOWN email. */
export const UPTIME_FAILS_TO_ALERT = 2;
export const UPTIME_TIMEOUT_MS = 10_000;
export const UPTIME_ALERT_TO = ["christian@sentiacoach.com", "christian.demarco447267@outlook.com"] as const;

export type UptimeTarget = { id: string; name: string; url: string; kind: "html" | "health" };
export const UPTIME_TARGETS: readonly UptimeTarget[] = [
  { id: "site", name: "sentiacoach.com", url: "https://sentiacoach.com/", kind: "html" },
  { id: "app", name: "sentiacoach.com/app", url: "https://sentiacoach.com/app/", kind: "html" },
  { id: "api", name: "API /health", url: "https://api.sentiacoach.com/health", kind: "health" },
];

export type CheckResult = { id: string; name: string; url: string; ok: boolean; status: number; detail: string; ms: number; via: string };
export type CheckState = { fails: number; alerted: boolean; since: string | null; last: string };
export type UptimeState = { checks: Record<string, CheckState> };

const blank = (): CheckState => ({ fails: 0, alerted: false, since: null, last: "ok" });

/** One check: HTTP 200 with the expected content, within the timeout. Never throws. */
export async function checkTarget(t: UptimeTarget, f: typeof fetch = fetch, now: () => number = Date.now): Promise<CheckResult> {
  const start = now();
  const base = { id: t.id, name: t.name, url: t.url };
  try {
    const res = await f(t.url, {
      headers: { "User-Agent": "SentiaUptime/1.0 (+https://sentiacoach.com)", "Cache-Control": "no-cache" },
      redirect: "follow",
      signal: AbortSignal.timeout(UPTIME_TIMEOUT_MS),
    });
    const body = await res.text();
    const ms = now() - start;
    // GitHub Pages (the rollback origin) adds this header; the Cloudflare site Worker doesn't.
    const via = res.headers.get("x-github-request-id") ? "github-pages" : "cloudflare";
    if (res.status !== 200) return { ...base, ok: false, status: res.status, detail: `HTTP ${res.status}`, ms, via };
    if (t.kind === "html") {
      if (!body.includes("Sentia")) return { ...base, ok: false, status: 200, detail: "Page loaded but the Sentia page content is missing", ms, via };
    } else {
      let ok = false;
      try {
        ok = (JSON.parse(body) as { ok?: unknown }).ok === true;
      } catch {
        ok = false;
      }
      if (!ok) return { ...base, ok: false, status: 200, detail: "Answered 200 but not {\"ok\": true}", ms, via };
    }
    return { ...base, ok: true, status: 200, detail: "ok", ms, via };
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    const detail = name === "TimeoutError" || name === "AbortError" ? `No answer within ${UPTIME_TIMEOUT_MS / 1000} s` : `Couldn't connect (${error instanceof Error ? error.message.slice(0, 120) : "network error"})`;
    return { ...base, ok: false, status: 0, detail, ms: now() - start, via: "none" };
  }
}

export type UptimeStep = { state: UptimeState; changed: boolean; down: CheckResult[]; recovered: CheckResult[] };

/** Pure: fold one round of results into the state and say which alerts to send. */
export function nextUptimeState(prev: UptimeState | null, results: CheckResult[], nowIso: string): UptimeStep {
  const checks: Record<string, CheckState> = {};
  const down: CheckResult[] = [];
  const recovered: CheckResult[] = [];
  let changed = !prev;
  for (const r of results) {
    const before = prev?.checks[r.id] ?? blank();
    let next: CheckState;
    if (r.ok) {
      next = blank();
      if (before.alerted) recovered.push(r);
    } else {
      // Counting stops at the alert threshold, so a long outage writes nothing more after the alert.
      const fails = Math.min(before.fails + 1, UPTIME_FAILS_TO_ALERT);
      const alerted = before.alerted || fails >= UPTIME_FAILS_TO_ALERT;
      if (alerted && !before.alerted) down.push(r);
      next = { fails, alerted, since: before.since ?? nowIso, last: r.detail.slice(0, 160) };
      // Keep the first error text while it's already alerted (no write per run for a changing message).
      if (before.alerted) next.last = before.last;
    }
    if (next.fails !== before.fails || next.alerted !== before.alerted || next.since !== before.since || next.last !== before.last) changed = true;
    checks[r.id] = next;
  }
  return { state: { checks }, changed, down, recovered };
}

function esc(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
}

function etTime(ms: number): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(new Date(ms));
}

export type UptimeEmailKind = "down" | "recovered" | "test";

/** Subject + bodies for one alert email. */
export function uptimeEmail(kind: UptimeEmailKind, rows: CheckResult[], now: number, since?: Record<string, string | null>): { subject: string; html: string; text: string } {
  const names = rows.map((r) => r.name).join(", ");
  const subject =
    kind === "down" ? `Sentia DOWN: ${names}` : kind === "recovered" ? `Sentia recovered: ${names}` : "SENTIA TEST: uptime alert (no action needed)";
  const intro =
    kind === "down"
      ? `${names} failed ${UPTIME_FAILS_TO_ALERT} checks in a row (5 minutes apart). You'll get one more email when ${rows.length === 1 ? "it's" : "they're"} back up; no repeats while it stays down.`
      : kind === "recovered"
        ? `${names} ${rows.length === 1 ? "is" : "are"} answering normally again.`
        : "This is a test of Sentia's uptime alerts. Nothing is wrong unless a line below says FAIL. Real alerts come after 2 failed checks in a row (every 5 minutes), plus one email when it recovers.";
  const lines = rows.map((r) => {
    const s = since?.[r.id];
    return `${r.ok ? "OK" : "FAIL"}  ${r.name}  ${r.url}  ${r.detail}${r.status ? ` (HTTP ${r.status})` : ""}, ${r.ms} ms${s ? `, failing since ${etTime(Date.parse(s))}` : ""}`;
  });
  const text = [intro, "", ...lines, "", `Checked ${etTime(now)} by the Sentia API Worker (cron every 5 minutes).`, "What to look at first: Cloudflare → Workers (sentia-site, sentia-api) and https://www.cloudflarestatus.com"].join("\n");
  const html = `<!doctype html><html><body style="font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#1f1b2e;">
<h2 style="margin:0 0 10px;color:${kind === "down" ? "#b91c1c" : kind === "recovered" ? "#047857" : "#7c3aed"};">${esc(subject)}</h2>
<p style="font-size:15px;line-height:1.5;">${esc(intro)}</p>
<table style="border-collapse:collapse;font-size:14px;">${rows
    .map(
      (r) =>
        `<tr><td style="padding:4px 12px 4px 0;font-weight:700;color:${r.ok ? "#047857" : "#b91c1c"};">${r.ok ? "OK" : "FAIL"}</td><td style="padding:4px 12px 4px 0;">${esc(r.name)}<br><span style="color:#6b6480;font-size:12px;">${esc(r.url)}</span></td><td style="padding:4px 0;">${esc(r.detail)}${r.status ? ` (HTTP ${r.status})` : ""}, ${r.ms} ms</td></tr>`,
    )
    .join("")}</table>
<p style="font-size:13px;color:#6b6480;">Checked ${esc(etTime(now))} by the Sentia API Worker (every 5 minutes). First places to look: Cloudflare → Workers (sentia-site, sentia-api) and <a href="https://www.cloudflarestatus.com">cloudflarestatus.com</a>.</p>
</body></html>`;
  return { subject, html, text };
}

async function emailAll(env: Env, mail: { subject: string; html: string; text: string }, f: typeof fetch): Promise<number> {
  let sent = 0;
  for (const to of UPTIME_ALERT_TO) if (await sendEmail(env, { to, ...mail }, f)) sent += 1;
  return sent;
}

export type UptimeRun = { results: CheckResult[]; down: string[]; recovered: string[]; emailed: number; wrote: boolean };

/** One cron run. Never throws. */
export async function runUptime(env: Env, f: typeof fetch = fetch, now: number = Date.now()): Promise<UptimeRun> {
  const results = await Promise.all(UPTIME_TARGETS.map((t) => checkTarget(t, f)));
  const out: UptimeRun = { results, down: [], recovered: [], emailed: 0, wrote: false };
  const kv = env.SENTIA_KV;
  if (!kv) return out;
  try {
    const prev = (await kv.get(UPTIME_KEY, "json")) as UptimeState | null;
    const step = nextUptimeState(prev, results, new Date(now).toISOString());
    // Save first, so a failed email never turns into an email every 5 minutes.
    if (step.changed) {
      await kv.put(UPTIME_KEY, JSON.stringify(step.state));
      out.wrote = true;
    }
    if (step.down.length) {
      const since = Object.fromEntries(step.down.map((r) => [r.id, step.state.checks[r.id]?.since ?? null]));
      out.emailed += await emailAll(env, uptimeEmail("down", step.down, now, since), f);
      console.error(`[uptime] DOWN ${step.down.map((r) => `${r.id}: ${r.detail}`).join("; ")}`);
    }
    if (step.recovered.length) {
      out.emailed += await emailAll(env, uptimeEmail("recovered", step.recovered, now), f);
      console.log(`[uptime] recovered ${step.recovered.map((r) => r.id).join(", ")}`);
    }
    out.down = step.down.map((r) => r.id);
    out.recovered = step.recovered.map((r) => r.id);
  } catch (error) {
    console.error(`[uptime] run failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  return out;
}

/** Owner routes: GET /admin/uptime (state + a fresh check), POST /admin/uptime/test (emails a SENTIA TEST copy). */
export async function handleUptimeRoute(ctx: { request: Request; env: Env; path: string; now: number; f: typeof fetch }): Promise<Response | null> {
  const { request, env, path, now, f } = ctx;
  if (path !== "/admin/uptime" && path !== "/admin/uptime/test") return null;
  const cors = corsHeaders(request.headers.get("Origin"), env);
  if (!isAdmin(request, env)) return errorJson(401, "Unauthorized.", cors);
  const results = await Promise.all(UPTIME_TARGETS.map((t) => checkTarget(t, f)));
  const state = env.SENTIA_KV ? ((await env.SENTIA_KV.get(UPTIME_KEY, "json")) as UptimeState | null) : null;
  if (path === "/admin/uptime" && request.method === "GET") return json({ state, results, to: UPTIME_ALERT_TO, cron: UPTIME_CRON }, 200, { ...cors, "Cache-Control": "no-store" });
  if (path === "/admin/uptime/test" && request.method === "POST") {
    const emailed = await emailAll(env, uptimeEmail("test", results, now), f);
    return json({ ok: emailed === UPTIME_ALERT_TO.length, emailed, to: UPTIME_ALERT_TO, results }, emailed ? 200 : 502, { ...cors, "Cache-Control": "no-store" });
  }
  return errorJson(405, "Method not allowed.", cors);
}
