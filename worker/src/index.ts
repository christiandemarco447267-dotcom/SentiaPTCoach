// Sentia pilot API (Cloudflare Worker).
//   GET  /health          which features are configured (no secrets revealed)
//   GET  /quote?symbols=  real quotes (Finnhub → Yahoo fallback), shared across users via the Cache API
//   POST /client-error    app crash/error reports (anonymous); emails an alert once per error per hour
//   GET  /admin/errors    owner only: rolling summary of recent app errors
//   POST /feedback        store a feedback message (+ optional webhook)
//   GET  /feedback/list   owner only (Authorization: Bearer ADMIN_TOKEN)
//   POST /event           anonymous usage counts (aggregate per day)
//   GET  /stats?days=7    owner only (Bearer ADMIN_TOKEN): daily usage counts + summary (pages, funnel, features, returns by first-seen week)
//   POST /coach           streamed AI coach answer (text/plain); daily allowance by plan (coach-limits.ts)
//   GET  /coach/usage     today's AI coach use for this account / network: { plan, used, limit }
//   /billing/*            Stripe Checkout, Customer Portal and webhook — see billing.ts
//   GET  /search?q=       ticker autocomplete (Finnhub symbol search; needs FINNHUB_API_KEY)
//   GET  /fundamentals, /peers, /universe, /sectors  company data, peers, curated list, sector-fund returns (fundamentals.ts)
//   GET  /news?symbols=MSFT,BP  headlines for the user's stocks (no symbols: "Market today"), cached 15 min (news.ts)
//   POST /compare/coach   Compare Coach: AI explanation of a company comparison (counts as an AI coach question)
//   POST /support/chat    Help chat fallback: short answers grounded in the support FAQ (needs an AI key)
//   POST /push/subscribe  optional background price alerts: save a Web Push subscription + active alerts
//   POST /push/unsubscribe
//   POST /push/reminder, /push/reminder/off  optional daily check-in reminder on market days (any signed-in plan) — see checkin-reminder.ts
//   GET /admin/uptime, POST /admin/uptime/test  owner only: uptime checks + a SENTIA TEST alert email — see uptime.ts
//   GET /referrals/me, POST /referrals/claim  invite a friend: $5 off their first Elite month, $5 off yours — see referrals.ts
//   /leagues, /leagues/*  friend leagues for signed-in accounts (create/join by code, leaderboards) — see leagues.ts
//   /auth/* and /account/*  accounts (email + password, passkeys) and per-account cloud save — see accounts.ts
//   cron (scheduled)      optional: checks stored alerts and sends Web Push (off until VAPID keys + a cron trigger are set)
//   cron (every trigger)  daily account backups in steps, 14 days kept (backups.ts; restore: scripts/restore-backup.mjs)
//   /account/recap, /recap/unsubscribe, /admin/recap/*  opt-in weekly trade recap email — see recap.ts
//   cron */5 * * * *      uptime checks + check-in reminders every run; the 15-minute work (alerts, backups) on :00/:15/:30/:45
//   cron */2 13-16 * * SAT,SUN  weekly recap batch (Sat + Sun 8 AM–noon ET, capped for Resend Pro's 50,000/month)
import { callCoach, CoachError, resolveProvider, validateCoachRequest } from "./coach";
import { intVar, type Env } from "./env";
import { listFeedback, MESSAGE_MAX, storeFeedback, forwardFeedback, validateFeedback, type FeedbackRecord } from "./feedback";
import { readStats, recordBatch, tallyBatch } from "./events";
import { summarize } from "./usage";
import { callVault } from "./account-vault";
import { clientIp, corsHeaders, errorJson, isAdmin, isAllowedOrigin, json, readJson } from "./http";
import { cacheApiBoardStore, getQuotes, parseSymbols, type QuoteBoardStore } from "./quote";
import { handleClientErrorRoute } from "./client-errors";
import { ipBucket, kvCounter, MemoryRateLimiter } from "./ratelimit";
import { deleteRecord, pushConfigured, runAlertCron, saveRecord, validateSubscribe } from "./push";
import { parseQuery, searchSymbols } from "./search";
import { handleAccountRoute } from "./accounts";
import { handleLeagueRoute } from "./leagues";
import { BACKUP_CRON, runBackupStep } from "./backups";
import { reportServerIssue } from "./ops";
import { handleRecapRoute, isRecapCron, runRecapBatch } from "./recap";
import { emailConfigured } from "./mailer";
import { handleBillingRoute, stripeCaller, stripeConfigured } from "./billing";
import { handleReferralRoute } from "./referrals";
import { coachLimitFor, coachSiteCaps, coachUsage, returnCoachQuestion, takeCoachQuestion, type CoachQuota } from "./coach-limits";
import { authenticate } from "./auth";
import { effectivePlan, type PlanId } from "./plans";
import { callSupport, SUPPORT_EMAIL, validateSupportRequest } from "./support-chat";
import { trimTrailingSlashes } from "./text";
import { handleSplitsRoute } from "./splits";
import { handleDayRangeRoute } from "./day-range";
import { deleteReminder, isSlot, runReminderPass, saveReminder } from "./checkin-reminder";
import { handleUptimeRoute, runUptime, UPTIME_CRON } from "./uptime";
import { getNews, parseNewsSymbols } from "./news";
import { getPeers, getRows, getSectors, getUniverse, newBudget, parseCompareSymbols, FUND_SOURCE, nyDate } from "./fundamentals";
import { callCompareCoach, COMPARE_DISCLAIMER, validateCompareCoach } from "./compare-coach";
import { recordAiOutcome, summarizeAi, type AiKind, type AiOutcome } from "./ai-call";

const quoteLimiter = new MemoryRateLimiter(60, 60_000);
const eventLimiter = new MemoryRateLimiter(30, 60_000);
const feedbackBurst = new MemoryRateLimiter(3, 60_000);
const coachBurst = new MemoryRateLimiter(6, 60_000);
const eliteCoachBurst = new MemoryRateLimiter(12, 60_000); // Elite: priority (a higher per-minute allowance)
const searchLimiter = new MemoryRateLimiter(40, 60_000);
const fundLimiter = new MemoryRateLimiter(30, 60_000);
const newsLimiter = new MemoryRateLimiter(30, 60_000);
const pushLimiter = new MemoryRateLimiter(20, 60_000);
const supportBurst = new MemoryRateLimiter(8, 60_000);
export const SUPPORT_DAILY_LIMIT_PER_IP = 40;
export const SUPPORT_DAILY_LIMIT_TOTAL = 1000;

export function resetSupportLimiter() {
  (supportBurst as unknown as { hits: Map<string, unknown> }).hits.clear();
}

export function resetFundLimiters() {
  (fundLimiter as unknown as { hits: Map<string, unknown> }).hits.clear();
  (newsLimiter as unknown as { hits: Map<string, unknown> }).hits.clear();
  (coachBurst as unknown as { hits: Map<string, unknown> }).hits.clear();
}

type Ctx = Pick<ExecutionContext, "waitUntil">;

/** The API's public origin (the cron has no request URL to take it from). */
const SENTIA_API_ORIGIN = "https://api.sentiacoach.com";
// Tests can swap in a fake shared quote board (production uses the Cache API).
let boardStore: QuoteBoardStore | undefined;
export function setQuoteBoardStoreForTests(store: QuoteBoardStore | undefined) {
  boardStore = store;
}

/** Who is asking the coach: a signed-in account (its plan) or a guest (free, counted per network). */
async function coachIdentity(request: Request, env: Env, now: number): Promise<{ uid: string | null; plan: PlanId }> {
  if (!env.SENTIA_KV || !(request.headers.get("Authorization") ?? "").startsWith("Bearer ")) return { uid: null, plan: "free" };
  const auth = await authenticate(request, env, now);
  return auth ? { uid: auth.user.id, plan: effectivePlan(auth.user.billing, now) } : { uid: null, plan: "free" };
}

export async function handle(request: Request, env: Env, ctx: Ctx, f: typeof fetch = fetch, now: number = Date.now()): Promise<Response> {
  const url = new URL(request.url);
  const origin = request.headers.get("Origin");
  const cors = corsHeaders(origin, env);
  const path = trimTrailingSlashes(url.pathname) || "/";

  if (request.method === "OPTIONS") {
    return new Response(null, { status: isAllowedOrigin(origin, env) ? 204 : 403, headers: cors });
  }
  // Browsers on other websites are refused; tools without an Origin (curl, the owner) are allowed.
  if (origin && !isAllowedOrigin(origin, env)) return errorJson(403, "Origin not allowed.", cors);

  const ip = clientIp(request);
  // Count each AI call's outcome (ok / retried / fallback and why) in the private stats, after the response.
  const aiStat = (kind: AiKind) => (r: { outcome: AiOutcome; attempts: number }) => ctx.waitUntil(recordAiOutcome(env, kind, r.outcome, r.attempts, now));

  try {
    if (path === "/" || path === "/health") {
      return json(
        {
          ok: true,
          quotes: { finnhub: Boolean(env.FINNHUB_API_KEY), yahooFallback: true },
          coach: Boolean(resolveProvider(env)),
          feedback: Boolean(env.SENTIA_KV),
          analytics: Boolean(env.SENTIA_KV),
          search: Boolean(env.FINNHUB_API_KEY),
          fundamentals: Boolean(env.FINNHUB_API_KEY),
          news: Boolean(env.FINNHUB_API_KEY),
          push: pushConfigured(env),
          accounts: Boolean(env.SENTIA_KV),
          emailVerification: emailConfigured(env),
          supportChat: Boolean(resolveProvider(env)),
          billing: stripeConfigured(env),
          leagues: Boolean(env.SENTIA_KV),
          referrals: Boolean(env.SENTIA_KV) && stripeConfigured(env),
        },
        200,
        { ...cors, "Cache-Control": "no-store" },
      );
    }

    if (path === "/quote" && request.method === "GET") {
      const limit = quoteLimiter.check(ip, now);
      if (!limit.ok) return errorJson(429, "Too many requests.", { ...cors, "Retry-After": String(limit.retryAfterSeconds) });
      const parsed = parseSymbols(url.searchParams.get("symbols"), env);
      if ("error" in parsed) return errorJson(400, parsed.error, cors);
      const { cache, ...body } = await getQuotes(parsed.symbols, env, f, now, {
        board: boardStore ?? cacheApiBoardStore(url.origin),
        defer: (p) => ctx.waitUntil(p),
      });
      for (const symbol of parsed.invalid) body.errors.push({ symbol, error: "unsupported ticker format" });
      return json(body, 200, {
        ...cors,
        "Cache-Control": "no-store",
        "X-Quote-Cache": `memory=${cache.memory};shared=${cache.shared};fetched=${cache.fetched};stale=${cache.stale}`,
        "Access-Control-Expose-Headers": "X-Quote-Cache",
      });
    }

    if (path === "/splits" && request.method === "GET") {
      const r = await handleSplitsRoute(url, ip, f, now);
      return json(r.body, r.status, { ...cors, "Cache-Control": "no-store" });
    }

    if (path === "/dayrange" && request.method === "GET") {
      const r = await handleDayRangeRoute(url, ip, f, now);
      return json(r.body, r.status, { ...cors, "Cache-Control": "no-store" });
    }

    if (path === "/search" && request.method === "GET") {
      if (!searchLimiter.check(ip, now).ok) return errorJson(429, "Too many requests.", cors);
      const parsed = parseQuery(url.searchParams.get("q"));
      if ("error" in parsed) return errorJson(400, parsed.error, cors);
      const results = await searchSymbols(parsed.q, env, f, now, async (symbols) => {
        const r = await getQuotes(symbols, env, f, now, { board: boardStore ?? cacheApiBoardStore(url.origin), defer: (p) => ctx.waitUntil(p) });
        return new Set(r.quotes.map((q) => q.symbol));
      });
      if (results === null) return errorJson(503, "Ticker search needs a market-data key on the server.", cors);
      return json({ results }, 200, { ...cors, "Cache-Control": "no-store" });
    }

    if (path === "/push/subscribe" && request.method === "POST") {
      if (!pushConfigured(env)) return errorJson(503, "Background alerts are not configured on this server.", cors);
      if (!pushLimiter.check(ip, now).ok) return errorJson(429, "Too many requests.", cors);
      // Background alerts are an Elite feature: when accounts are on, only a signed-in Elite member can subscribe.
      if (env.SENTIA_KV) {
        const who = await coachIdentity(request, env, now);
        if (!who.uid) return errorJson(401, "Sign in to turn on background alerts.", cors);
        if (who.plan !== "elite") return errorJson(403, "Background alerts are part of Elite.", cors);
      }
      const parsed = validateSubscribe(await readJson(request, 20_000));
      if (!parsed.ok) return errorJson(400, parsed.error, cors);
      await saveRecord(env, parsed.sub, parsed.alerts, now);
      return json({ ok: true, alerts: parsed.alerts.length }, 200, cors);
    }

    if (path === "/push/reminder" && request.method === "POST") {
      if (!pushConfigured(env) || !env.SENTIA_KV) return errorJson(503, "Reminders are not configured on this server.", cors);
      if (!pushLimiter.check(ip, now).ok) return errorJson(429, "Too many requests.", cors);
      // Any signed-in plan (keeps anonymous sign-ups from filling storage).
      const who = await coachIdentity(request, env, now);
      if (!who.uid) return errorJson(401, "Sign in to turn on the daily reminder.", cors);
      const body = (await readJson(request, 4000)) as { subscription?: unknown; slot?: unknown; prev?: unknown } | null;
      if (!isSlot(body?.slot)) return errorJson(400, "Pick one of the reminder times.", cors);
      const parsed = validateSubscribe({ subscription: body?.subscription, alerts: [] });
      if (!parsed.ok) return errorJson(400, parsed.error, cors);
      await saveReminder(env.SENTIA_KV, parsed.sub, body.slot, isSlot(body.prev) ? body.prev : null);
      return json({ ok: true, slot: body.slot }, 200, cors);
    }

    if (path === "/push/reminder/off" && request.method === "POST") {
      if (!pushLimiter.check(ip, now).ok) return errorJson(429, "Too many requests.", cors);
      const body = (await readJson(request, 4000)) as { endpoint?: unknown; slot?: unknown } | null;
      if (env.SENTIA_KV && typeof body?.endpoint === "string" && body.endpoint.length <= 1000) {
        await deleteReminder(env.SENTIA_KV, body.endpoint, isSlot(body.slot) ? body.slot : null);
      }
      return json({ ok: true }, 200, cors);
    }

    const uptime = await handleUptimeRoute({ request, env, path, now, f });
    if (uptime) return uptime;

    if (path === "/push/unsubscribe" && request.method === "POST") {
      if (!pushLimiter.check(ip, now).ok) return errorJson(429, "Too many requests.", cors);
      const body = (await readJson(request, 4000)) as { endpoint?: unknown } | null;
      if (typeof body?.endpoint === "string") await deleteRecord(env, body.endpoint);
      return json({ ok: true }, 200, cors);
    }

    if (path === "/feedback" && request.method === "POST") {
      if (!env.SENTIA_KV) return errorJson(503, "Feedback storage is not configured.", cors);
      if (!feedbackBurst.check(ip, now).ok) return errorJson(429, "Please wait a minute before sending more feedback.", cors);
      const body = await readJson(request, MESSAGE_MAX * 2 + 4000);
      const result = validateFeedback(body);
      // Pretend success to bots that fill the honeypot, so they don't adapt.
      if (!result.ok) return result.spam ? json({ ok: true }, 200, cors) : errorJson(400, result.error, cors);
      const hourly = await kvCounter(env.SENTIA_KV, `${await ipBucket(ip, "fb", now)}:${new Date(now).getUTCHours()}`, 10, 3600);
      if (!hourly.ok) return errorJson(429, "Feedback limit reached for now. Try again later.", cors);
      const record: FeedbackRecord = { ...result.record, id: crypto.randomUUID(), createdAt: new Date(now).toISOString() };
      await storeFeedback(env, record, now);
      ctx.waitUntil(forwardFeedback(env, record, f));
      return json({ ok: true, id: record.id }, 201, cors);
    }

    if (path === "/feedback/list" && request.method === "GET") {
      if (!isAdmin(request, env)) return errorJson(401, "Unauthorized.", cors);
      const limit = intVar(url.searchParams.get("limit") ?? undefined, 50, 1, 200);
      const page = await listFeedback(env, limit, url.searchParams.get("cursor") ?? undefined);
      return json(page, 200, { ...cors, "Cache-Control": "no-store" });
    }

    if (path === "/admin/account/resync" && request.method === "POST") {
      // After scripts/restore-backup.mjs writes a restored copy straight to KV: the account's vault
      // (account-vault.ts) adopts it once KV shows that revision. Admin token only.
      if (!isAdmin(request, env)) return errorJson(401, "Unauthorized.", cors);
      const body = (await readJson(request, 2000)) as { uid?: unknown; revision?: unknown; logAt?: unknown } | null;
      if (typeof body?.uid !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(body.uid) || typeof body.revision !== "number") return errorJson(400, "uid and revision required.", cors);
      const res = await callVault(env, body.uid, "resync", { body: JSON.stringify({ revision: body.revision, logAt: body.logAt }), headers: { "Content-Type": "application/json" }, now });
      if (!res) return json({ ok: true, vault: false }, 200, { ...cors, "Cache-Control": "no-store" });
      return json(await res.json(), res.status, { ...cors, "Cache-Control": "no-store" });
    }

    if (path === "/event" && request.method === "POST") {
      if (!env.SENTIA_KV) return errorJson(503, "Analytics storage is not configured.", cors);
      if (!eventLimiter.check(ip, now).ok) return errorJson(429, "Too many requests.", cors);
      const add = tallyBatch(await readJson(request, 8000));
      if (!add) return errorJson(400, "No valid events.", cors);
      await recordBatch(env, add, now);
      return new Response(null, { status: 204, headers: cors });
    }

    if (path === "/stats" && request.method === "GET") {
      if (!isAdmin(request, env)) return errorJson(401, "Unauthorized.", cors);
      const days = intVar(url.searchParams.get("days") ?? undefined, 7, 1, 60);
      const list = await readStats(env, days, now);
      const summary = summarize(list);
      return json({ days: list, summary: { ...summary, ai: summarizeAi(aiEvents(list)) } }, 200, { ...cors, "Cache-Control": "no-store" });
    }

    if (path === "/coach/usage" && request.method === "GET") {
      const who = await coachIdentity(request, env, now);
      // siteLimit / guestSiteLimit: the whole-site free cap and the guests' half of it (counts only, no usage).
      const site = coachSiteCaps(env);
      if (!env.SENTIA_KV) return json({ plan: who.plan, used: 0, limit: coachLimitFor(env, who.plan), siteLimit: site.total, guestSiteLimit: site.guests }, 200, { ...cors, "Cache-Control": "no-store" });
      const usage = await coachUsage(env, env.SENTIA_KV, ip, who.uid, who.plan, now);
      return json({ plan: usage.plan, used: usage.used, limit: usage.limit, siteLimit: site.total, guestSiteLimit: site.guests }, 200, { ...cors, "Cache-Control": "no-store" });
    }

    // Dec 29, 2026: Market Explorer + Compare Coach data (fundamentals.ts). Cached; "—" for anything missing.
    if ((path === "/fundamentals" || path === "/peers" || path === "/universe" || path === "/sectors") && request.method === "GET") {
      const limit = fundLimiter.check(ip, now);
      if (!limit.ok) return errorJson(429, "Too many requests.", { ...cors, "Retry-After": String(limit.retryAfterSeconds) });
      if (!env.FINNHUB_API_KEY) return errorJson(503, "Company data needs a market-data key on the server.", cors);
      const headers = { ...cors, "Cache-Control": "no-store" };
      if (path === "/fundamentals") {
        const parsed = parseCompareSymbols(url.searchParams.get("symbols"));
        if ("error" in parsed) return errorJson(400, parsed.error, cors);
        return json(await getRows(parsed.symbols, url.searchParams.get("rec") === "1", env, f, now), 200, headers);
      }
      if (path === "/peers") {
        const parsed = parseCompareSymbols(url.searchParams.get("symbol"));
        if ("error" in parsed || parsed.symbols.length !== 1) return errorJson(400, "Pass ?symbol=MSFT", cors);
        const symbol = parsed.symbols[0] as string;
        const peers = await getPeers(symbol, env, f, now, newBudget());
        if (!peers) return errorJson(502, "Peers are unavailable right now.", cors);
        return json({ symbol, peers: peers.peers.slice(0, 3), more: peers.peers.slice(3), asOf: peers.asOf, source: FUND_SOURCE }, 200, headers);
      }
      if (path === "/universe") {
        const u = await getUniverse(env, f, now);
        return json({ ...u, source: FUND_SOURCE, asOf: nyDate(now) }, 200, headers);
      }
      return json(await getSectors(env, f, now), 200, headers);
    }

    // Dec 29, 2026: headlines for the user's own stocks (news.ts). Links only, no article text or images.
    if (path === "/news" && request.method === "GET") {
      const limit = newsLimiter.check(ip, now);
      if (!limit.ok) return errorJson(429, "Too many requests.", { ...cors, "Retry-After": String(limit.retryAfterSeconds) });
      if (!env.FINNHUB_API_KEY) return errorJson(503, "News needs a market-data key on the server.", cors);
      const symbols = parseNewsSymbols(url.searchParams.get("symbols"));
      const num = (k: string) => {
        const v = Number(url.searchParams.get(k));
        return Number.isFinite(v) && v > 0 ? Math.floor(v) : undefined;
      };
      const answer = await getNews(symbols, env, f, now, { limit: num("limit"), per: num("per") });
      return json(answer, 200, { ...cors, "Cache-Control": "no-store" });
    }

    if (path === "/compare/coach" && request.method === "POST") {
      const who = await coachIdentity(request, env, now);
      const burst = who.plan === "elite" ? eliteCoachBurst : coachBurst;
      if (!burst.check(who.uid ?? ip, now).ok) return errorJson(429, "Slow down a little — try again in a minute.", cors);
      if (!env.FINNHUB_API_KEY) return errorJson(503, "Company data needs a market-data key on the server.", cors);
      const parsed = validateCompareCoach(await readJson(request, 2000));
      if (!parsed.ok) return errorJson(400, parsed.error, cors);
      const data = await getRows(parsed.symbols, true, env, f, now);
      if (data.rows.length < 2) return errorJson(502, "Not enough company data to compare right now.", cors);
      let quota: CoachQuota | null = null;
      if (resolveProvider(env) && env.SENTIA_KV) {
        quota = await takeCoachQuestion(env, env.SENTIA_KV, ip, who.uid, who.plan, now);
        if (!quota.ok) {
          return json({ error: quota.error, limitReached: true, plan: quota.plan, limit: quota.limit, upgrade: quota.upgrade === true }, 429, cors);
        }
      }
      const out = await callCompareCoach(env, data.rows, f, aiStat("compare"));
      // A built-in (rule-based) answer isn't an AI question: give it back so it doesn't count against the
      // user's daily chats or the guest / whole-site free caps (Dec 29, 2026 bug scan).
      if (quota && !out.ai && env.SENTIA_KV) quota = { ...quota, used: await returnCoachQuestion(env.SENTIA_KV, ip, who.uid, who.plan, now) };
      return json(
        { answer: out.answer, ai: out.ai, disclaimer: COMPARE_DISCLAIMER, rows: data.rows, errors: data.errors, ...(quota ? { used: quota.used, limit: quota.limit } : {}) },
        200,
        { ...cors, "Cache-Control": "no-store" },
      );
    }

    if (path === "/coach" && request.method === "POST") {
      if (!resolveProvider(env)) return errorJson(503, "AI coach is not configured.", cors);
      const who = await coachIdentity(request, env, now);
      const burst = who.plan === "elite" ? eliteCoachBurst : coachBurst;
      if (!burst.check(who.uid ?? ip, now).ok) return errorJson(429, "Slow down a little — try again in a minute.", cors);
      const parsed = validateCoachRequest(await readJson(request, 10_000));
      if (!parsed.ok) return errorJson(400, parsed.error, cors);
      let quota: CoachQuota | null = null;
      if (env.SENTIA_KV) {
        quota = await takeCoachQuestion(env, env.SENTIA_KV, ip, who.uid, who.plan, now);
        if (!quota.ok) {
          return json({ error: quota.error, limitReached: true, plan: quota.plan, limit: quota.limit, upgrade: quota.upgrade === true }, 429, cors);
        }
      }
      const { stream, provider, model, maxTokens } = await callCoach(env, parsed.value, f, who.plan, aiStat("coach"));
      return new Response(stream, {
        status: 200,
        headers: {
          ...cors,
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Coach-Provider": provider,
          "X-Coach-Model": model,
          "X-Coach-Max-Tokens": String(maxTokens),
          "X-Coach-Plan": who.plan,
          ...(quota ? { "X-Coach-Used": String(quota.used), "X-Coach-Limit": String(quota.limit) } : {}),
          "Access-Control-Expose-Headers": "X-Coach-Provider, X-Coach-Model, X-Coach-Plan, X-Coach-Used, X-Coach-Limit",
        },
      });
    }

    if (path === "/support/chat" && request.method === "POST") {
      const fallback = { answered: false, supportEmail: SUPPORT_EMAIL };
      if (!resolveProvider(env)) return json({ ...fallback, reason: "not-configured" }, 200, { ...cors, "Cache-Control": "no-store" });
      if (!supportBurst.check(ip, now).ok) return errorJson(429, "Slow down a little and try again in a minute.", cors);
      const parsed = validateSupportRequest(await readJson(request, 6000));
      if (!parsed.ok) return errorJson(400, parsed.error, cors);
      if (env.SENTIA_KV) {
        const mine = await kvCounter(env.SENTIA_KV, await ipBucket(ip, "support", now), SUPPORT_DAILY_LIMIT_PER_IP, 86_400);
        if (!mine.ok) return json({ ...fallback, reason: "daily-limit" }, 200, { ...cors, "Cache-Control": "no-store" });
        const all = await kvCounter(env.SENTIA_KV, `rl:support-total:${new Date(now).toISOString().slice(0, 10)}`, SUPPORT_DAILY_LIMIT_TOTAL, 86_400);
        if (!all.ok) return json({ ...fallback, reason: "daily-limit" }, 200, { ...cors, "Cache-Control": "no-store" });
      }
      let answer;
      try {
        answer = await callSupport(env, parsed.value, f, aiStat("support"));
      } catch {
        return json({ ...fallback, reason: "provider-error" }, 200, { ...cors, "Cache-Control": "no-store" });
      }
      if (!answer || !answer.answered) return json(fallback, 200, { ...cors, "Cache-Control": "no-store" });
      return json({ answered: true, answer: answer.answer, supportEmail: SUPPORT_EMAIL }, 200, { ...cors, "Cache-Control": "no-store" });
    }

    const clientError = await handleClientErrorRoute({ request, env, path, cors, ip, now, url, ctx, f });
    if (clientError) return clientError;

    const billing = await handleBillingRoute({ request, env, path, cors, ip, now, f });
    if (billing) return billing;

    const referrals = await handleReferralRoute({ request, env, path, cors, ip, now, stripeReady: stripeConfigured(env), stripe: stripeCaller(env, f) });
    if (referrals) return referrals;

    const leagues = await handleLeagueRoute({ request, env, path, cors, now, url });
    if (leagues) return leagues;

    const recap = await handleRecapRoute({ request, env, path, cors, now, url, f });
    if (recap) return recap;

    const account = await handleAccountRoute({ request, env, path, cors, ip, now, url, f });
    if (account) return account;

    return errorJson(404, "Not found.", cors);
  } catch (error) {
    if (error instanceof CoachError) return errorJson(error.status, error.message, cors);
    return errorJson(500, "Something went wrong.", cors);
  }
}

/** Cron: background price alerts (no-op unless push is configured). */
export async function scheduled(env: Env, f: typeof fetch = fetch, now: number = Date.now()) {
  return runAlertCron(
    env,
    async (symbols) => {
      const prices = new Map<string, number>();
      for (let i = 0; i < symbols.length; i += 25) {
        // Shares the quote board with visitors' requests, so recently fetched prices aren't fetched again.
        const res = await getQuotes(symbols.slice(i, i + 25), env, f, now, { board: boardStore ?? cacheApiBoardStore(SENTIA_API_ORIGIN) });
        for (const q of res.quotes) prices.set(q.symbol, q.price);
      }
      return prices;
    },
    f,
    now,
  );
}

/** One backup step; a failed step or a day still unfinished in the evening is raised to the owner. */
export async function backupStep(env: Env, kv: KVNamespace, now: number = Date.now(), f: typeof fetch = fetch): Promise<void> {
  try {
    const r = await runBackupStep(kv, now);
    if (r.step > 0 && (r.migrated || r.deleted || r.purged || !r.complete)) console.log("daily backup step", JSON.stringify(r));
    // 12 hours after the start every step should long be done: say so once an hour.
    if (!r.complete && new Date(now).getUTCHours() === 19 && new Date(now).getUTCMinutes() < 15) {
      await reportServerIssue(env, "backup", "Daily backup still not complete after 12 hours", `${r.date}: ${r.accounts} accounts in ${r.step} steps`, now, f);
    }
  } catch (error) {
    await reportServerIssue(env, "backup", "Daily backup step failed", error instanceof Error ? error.message : String(error), now, f);
  }
}

/** Is this cron time on :00, :15, :30 or :45 (the old 15-minute schedule)? */
export function isQuarterHour(ms: number): boolean {
  return new Date(ms).getUTCMinutes() % 15 === 0;
}

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return handle(request, env, ctx);
  },
  scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): void {
    if (isRecapCron(controller.cron)) {
      ctx.waitUntil(runRecapBatch(env).then(() => undefined));
      return;
    }
    // Every 5 minutes (Dec 28, 2026; was */15): uptime checks and check-in reminders run on every
    // trigger; the 15-minute work below (backup steps, price alerts) only on :00/:15/:30/:45, exactly
    // as before. One trigger instead of a new one: Workers Free allows 5 cron triggers.
    if (controller.cron === UPTIME_CRON) {
      const at = controller.scheduledTime || Date.now();
      ctx.waitUntil(runUptime(env).then(() => undefined));
      ctx.waitUntil(runReminderPass(env, at).then(() => undefined));
      if (!isQuarterHour(at)) return;
    }
    // Daily backups run in steps (one per invocation, under the 1,000 KV-operation limit): the 07:15
    // 15-minute trigger starts the day, each later one continues it, then it costs one read (backups.ts).
    if (env.SENTIA_KV) ctx.waitUntil(backupStep(env, env.SENTIA_KV));
    if (controller.cron === BACKUP_CRON) return;
    ctx.waitUntil(scheduled(env).then(() => undefined));
  },
} satisfies ExportedHandler<Env>;

/** All ai_* event counts over the days read for /stats. */
function aiEvents(days: { events?: Record<string, number> }[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const d of days) for (const [k, v] of Object.entries(d.events ?? {})) if (k.startsWith("ai_")) out[k] = (out[k] ?? 0) + v;
  return out;
}
