// Friend leagues on Sentia accounts (replaces the old Firestore leagues).
//
//   POST /leagues/create   (Bearer, Elite) { name, summary }          → 201 { league }
//   POST /leagues/join     (Bearer, any plan) { code, summary }       → { league }
//
// Plans (Dec 21, 2026): creating a league needs Elite; joining one by invite code/link is open to
// every signed-in account (Free and Base too), so an Elite member can invite friends for free.
//   GET  /leagues?codes=A,B (Bearer)                                   → { leagues: [league], missing: [code] }
//   POST /leagues/publish  (Bearer) { codes: [..], summary }           → { updated, unchanged, throttled, missing } (code lists)
//   POST /leagues/leave    (Bearer) { code }                           → { ok }
//
//   league = { code, name, members: [{ id, you, displayName, disciplineScore, monthlyReturnPct, updatedAt }] }
//
// Storage: ONE KV key per league, holding the league and every member's small public summary:
//   lg:<CODE> → LeagueRecord JSON
// so a leaderboard costs one KV read, and a member's update costs one KV write. The leaderboard is
// ranked on the device from these summaries; nothing else from the account (holdings, trades,
// balances) is ever sent here.
//
// Workers FREE plan budget (KV: 1,000 writes/day, 100,000 reads/day, shared with the rest of the API):
// a summary is written only when it changed (and at most every PUBLISH_MIN_INTERVAL_MS per league),
// plus one "still here" refresh per day; unchanged publishes cost a read, not a write.
//
// Changes are serialized per league (F50, Dec 23, 2026): every create / join / publish / leave for a
// code runs inside that league's Durable Object (LeagueRoom, one per code), which holds the record in
// its own strongly consistent storage and writes it through to lg:<CODE> so leaderboard reads stay a
// single KV read. Two people joining at the same moment both stay on the roster. Without the binding
// (tests, local dev) the same operations run directly on KV.
import { authenticate, sha256Hex } from "./auth";
import { readState } from "./account-state";
import { errorJson, json, readJson } from "./http";
import { effectivePlan } from "./plans";
import { kvCounter, MemoryRateLimiter } from "./ratelimit";
import type { Env } from "./env";
import { LEAGUE_CODE_RE, LIMITS } from "./limits";

export const LEAGUE_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export { LEAGUE_CODE_RE };
export const LEAGUE_NAME_MAX = LIMITS.leagueNameMax;
export const DISPLAY_NAME_MAX = LIMITS.leagueDisplayNameMax;
export const MAX_MEMBERS = 50;
/** Matches LIMITS.maxLeagues in the app. */
export const MAX_LEAGUES_PER_ACCOUNT = LIMITS.maxLeagues;
export const CREATES_PER_DAY = 10;
/** New leagues an account can join per day (abuse guard now that joining is free; rejoins don't count). */
export const JOINS_PER_DAY = 20;
/** A changed summary is written at most this often per league (the app also waits between pushes). */
export const PUBLISH_MIN_INTERVAL_MS = 5 * 60 * 1000;
/** An unchanged summary is re-stamped once a day so "updated x ago" stays honest. */
export const HEARTBEAT_MS = 24 * 3600 * 1000;

export type MemberSummary = { displayName: string; disciplineScore: number; monthlyReturnPct: number | null };
type MemberRow = MemberSummary & { joinedAt: number; updatedAt: number };
export type LeagueRecord = { v: 1; name: string; createdBy: string; createdAt: number; members: Record<string, MemberRow> };
export type MemberView = MemberSummary & { id: string; you: boolean; updatedAt: number };
export type LeagueView = { code: string; name: string; members: MemberView[] };

const leagueKey = (code: string) => `lg:${code}`;

const writeBurst = new MemoryRateLimiter(30, 60_000); // create / join / publish / leave, per account
const readBurst = new MemoryRateLimiter(40, 60_000); // leaderboard polls, per account

export function resetLeagueLimiters() {
  for (const l of [writeBurst, readBurst]) (l as unknown as { hits: Map<string, unknown> }).hits.clear();
}

// ---- validation -------------------------------------------------------------------------

const CONTROL = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g;

function cleanText(raw: unknown, max: number): string | null {
  if (typeof raw !== "string") return null;
  const text = raw.replace(CONTROL, "").replace(/\s+/g, " ").trim();
  if (!text) return null;
  return Array.from(text).slice(0, max).join("").trim() || null;
}

export function normalizeCode(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const code = raw.toUpperCase().replace(/[\s-]/g, "");
  return LEAGUE_CODE_RE.test(code) ? code : null;
}

export function validateLeagueName(raw: unknown): string | null {
  return cleanText(raw, LEAGUE_NAME_MAX);
}

/** The only data a member shares. Out-of-range numbers are rejected rather than clamped. */
export function validateSummary(raw: unknown): MemberSummary | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const displayName = cleanText(r.displayName, DISPLAY_NAME_MAX);
  const score = r.disciplineScore;
  const ret = r.monthlyReturnPct;
  if (!displayName) return null;
  if (typeof score !== "number" || !Number.isInteger(score) || score < 0 || score > 100) return null;
  if (ret !== null && (typeof ret !== "number" || !Number.isFinite(ret) || ret < -100 || ret > 1000)) return null;
  return { displayName, disciplineScore: score, monthlyReturnPct: ret === null ? null : Math.round(ret * 100) / 100 };
}

export function generateCode(random: () => number = Math.random): string {
  let code = "";
  for (let i = 0; i < 6; i += 1) code += LEAGUE_CODE_ALPHABET[Math.floor(random() * LEAGUE_CODE_ALPHABET.length) % LEAGUE_CODE_ALPHABET.length];
  return code;
}

// ---- storage ----------------------------------------------------------------------------

export async function readLeague(kv: KVNamespace, code: string): Promise<LeagueRecord | null> {
  const raw = await kv.get(leagueKey(code));
  if (!raw) return null;
  try {
    const rec = JSON.parse(raw) as LeagueRecord;
    if (!rec || typeof rec.name !== "string" || !rec.members || typeof rec.members !== "object") return null;
    return rec;
  } catch {
    return null;
  }
}

async function writeLeague(kv: KVNamespace, code: string, rec: LeagueRecord): Promise<void> {
  await kv.put(leagueKey(code), JSON.stringify(rec));
}

/** Members are shown by an id that is stable within the league but isn't the account id. */
async function memberId(code: string, uid: string): Promise<string> {
  return (await sha256Hex(`league:${code}:${uid}`)).slice(0, 16);
}

export async function viewLeague(code: string, rec: LeagueRecord, uid: string): Promise<LeagueView> {
  const members: MemberView[] = [];
  for (const [memberUid, row] of Object.entries(rec.members)) {
    members.push({
      id: await memberId(code, memberUid),
      you: memberUid === uid,
      displayName: row.displayName,
      disciplineScore: row.disciplineScore,
      monthlyReturnPct: row.monthlyReturnPct,
      updatedAt: row.updatedAt,
    });
  }
  return { code, name: rec.name, members };
}

const sameSummary = (a: MemberSummary, b: MemberSummary) =>
  a.displayName === b.displayName && a.disciplineScore === b.disciplineScore && a.monthlyReturnPct === b.monthlyReturnPct;

export type PublishOutcome = "updated" | "unchanged" | "throttled" | "missing";

// ---- serialized changes (one league at a time) ---------------------------------------------

export type LeagueOp =
  | { op: "create"; uid: string; name: string; summary: MemberSummary; now: number }
  | { op: "join"; uid: string; summary: MemberSummary; now: number }
  | { op: "publish"; uid: string; summary: MemberSummary; now: number }
  | { op: "leave"; uid: string; now: number }
  /** Read the strongly consistent copy (no write). */
  | { op: "read"; now: number };

export type LeagueOpResult =
  | { ok: true; rec: LeagueRecord | null; outcome?: PublishOutcome; joined?: boolean }
  | { ok: false; status: number; error: string; reason: "exists" | "not-found" | "full" };

/** Where one league's record is read and written while an operation runs. */
export type LeagueStore = { read(): Promise<LeagueRecord | null>; write(rec: LeagueRecord): Promise<void> };

/** The single place a league record changes. Runs under the league's lock (LeagueRoom) in production. */
export async function applyLeagueOp(store: LeagueStore, op: LeagueOp): Promise<LeagueOpResult> {
  const rec = await store.read();
  const now = op.now;
  if (op.op === "read") return { ok: true, rec };
  if (op.op === "create") {
    if (rec) return { ok: false, status: 409, error: "Code taken.", reason: "exists" };
    const fresh: LeagueRecord = { v: 1, name: op.name, createdBy: op.uid, createdAt: now, members: { [op.uid]: { ...op.summary, joinedAt: now, updatedAt: now } } };
    await store.write(fresh);
    return { ok: true, rec: fresh };
  }
  if (!rec) return op.op === "join" ? { ok: false, status: 404, error: "No league found with that code.", reason: "not-found" } : { ok: true, rec: null, outcome: "missing" };
  const row = rec.members[op.uid];
  if (op.op === "join") {
    if (!row && Object.keys(rec.members).length >= MAX_MEMBERS) return { ok: false, status: 409, error: `This league is full (${MAX_MEMBERS} members).`, reason: "full" };
    if (!row || !sameSummary(row, op.summary)) {
      rec.members[op.uid] = { ...op.summary, joinedAt: row?.joinedAt ?? now, updatedAt: now };
      await store.write(rec);
    }
    return { ok: true, rec, joined: !row };
  }
  if (op.op === "publish") {
    if (!row) return { ok: true, rec, outcome: "missing" };
    const changed = !sameSummary(row, op.summary);
    const age = now - row.updatedAt;
    if (!changed && age < HEARTBEAT_MS) return { ok: true, rec, outcome: "unchanged" };
    if (changed && age >= 0 && age < PUBLISH_MIN_INTERVAL_MS) return { ok: true, rec, outcome: "throttled" };
    rec.members[op.uid] = { ...op.summary, joinedAt: row.joinedAt, updatedAt: now };
    await store.write(rec);
    return { ok: true, rec, outcome: "updated" };
  }
  // leave
  if (row) {
    delete rec.members[op.uid];
    await store.write(rec);
  }
  return { ok: true, rec };
}

/**
 * The league as it is right now. KV is read first (cheap), but a KV read can lag a write by up to
 * ~60 s, and a lookup that found nothing is cached too: a league created a moment ago (or a join that
 * just happened) can look missing. So when KV shows no league, or doesn't list `uid` yet, ask the
 * league's Durable Object, which holds the current copy. Without the object bound: KV only.
 */
export async function readLeagueFresh(env: Env, kv: KVNamespace, code: string, uid?: string): Promise<LeagueRecord | null> {
  const cached = await readLeague(kv, code);
  if (cached && (!uid || cached.members[uid])) return cached;
  if (!env.LEAGUE_ROOMS) return cached;
  const r = await runLeagueOp(env, kv, code, { op: "read", now: Date.now() });
  return r.ok ? (r.rec ?? cached) : cached;
}

const kvStore = (kv: KVNamespace, code: string): LeagueStore => ({ read: () => readLeague(kv, code), write: (rec) => writeLeague(kv, code, rec) });

/** Run one operation on a league: through its Durable Object when bound, else straight on KV. */
export async function runLeagueOp(env: Env, kv: KVNamespace, code: string, op: LeagueOp): Promise<LeagueOpResult> {
  const rooms = env.LEAGUE_ROOMS;
  if (!rooms) return applyLeagueOp(kvStore(kv, code), op);
  const res = await rooms.get(rooms.idFromName(code)).fetch(`https://league-room/${code}`, { method: "POST", body: JSON.stringify(op), headers: { "Content-Type": "application/json" } });
  if (!res.ok) throw new Error(`league room ${res.status}`);
  return (await res.json()) as LeagueOpResult;
}

/** Update one member row if it changed. Costs a KV write only when something is saved. */
export async function publishTo(env: Env, kv: KVNamespace, code: string, uid: string, summary: MemberSummary, now: number): Promise<PublishOutcome> {
  const r = await runLeagueOp(env, kv, code, { op: "publish", uid, summary, now });
  return r.ok ? (r.outcome ?? "missing") : "missing";
}

/** Take an account out of every league it is in (used when the account is deleted). */
export async function leaveAllLeagues(env: Env, kv: KVNamespace, uid: string, codes: readonly string[], now: number = Date.now()): Promise<void> {
  for (const code of new Set(codes)) {
    const normalized = normalizeCode(code);
    if (normalized) await runLeagueOp(env, kv, normalized, { op: "leave", uid, now });
  }
}

/**
 * One friend league's lock + strongly consistent copy (Durable Object, one instance per code).
 * Operations queue one after another; the record lives in DO storage and is written through to KV.
 */
export class LeagueRoom {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly state: { storage: { get<T>(key: string): Promise<T | undefined>; put<T>(key: string, value: T): Promise<void> } },
    private readonly env: Env,
  ) {}

  async fetch(request: Request): Promise<Response> {
    const kv = this.env.SENTIA_KV;
    const code = normalizeCode(new URL(request.url).pathname.slice(1));
    if (!kv || !code || request.method !== "POST") return new Response("bad request", { status: 400 });
    const op = (await request.json()) as LeagueOp;
    const storage = this.state.storage;
    const store: LeagueStore = {
      read: async () => (await storage.get<LeagueRecord>("rec")) ?? (await readLeague(kv, code)),
      write: async (rec) => {
        await storage.put("rec", rec);
        await writeLeague(kv, code, rec);
      },
    };
    const run = this.queue.then(() => applyLeagueOp(store, op));
    this.queue = run.catch(() => undefined);
    try {
      return Response.json(await run);
    } catch {
      return new Response("league update failed", { status: 500 });
    }
  }
}

/** League codes saved in the account's cloud copy (state.leagues). */
export async function savedLeagueCodes(kv: KVNamespace, uid: string): Promise<string[]> {
  const rec = await readState(kv, uid);
  const list = (rec?.payload?.state as { leagues?: unknown } | undefined)?.leagues;
  return Array.isArray(list) ? list.filter((c): c is string => typeof c === "string").slice(0, 50) : [];
}

// ---- routes -----------------------------------------------------------------------------

type RouteArgs = { request: Request; env: Env; path: string; cors: Record<string, string>; now: number; url: URL };

const NOT_ELITE = "Creating a league is part of Elite. Anyone with a Sentia account can join a friend's league with its code.";

/** Handles /leagues and /leagues/*; returns null for any other path. */
export async function handleLeagueRoute(args: RouteArgs): Promise<Response | null> {
  const { request, env, path, cors, now, url } = args;
  if (path !== "/leagues" && !path.startsWith("/leagues/")) return null;
  const kv = env.SENTIA_KV;
  if (!kv) return errorJson(503, "Leagues are not set up on this server.", cors);
  const noStore = { ...cors, "Cache-Control": "no-store" };
  const method = request.method;

  const auth = await authenticate(request, env, now);
  if (!auth) return errorJson(401, "Sign in to use leagues.", cors);
  const uid = auth.user.id;
  const elite = effectivePlan(auth.user.billing, now) === "elite";

  if (path === "/leagues" && method === "GET") {
    if (!readBurst.check(uid, now).ok) return errorJson(429, "Too many requests. Please wait a minute.", { ...cors, "Retry-After": "60" });
    const codes = [...new Set((url.searchParams.get("codes") ?? "").split(",").map(normalizeCode).filter((c): c is string => Boolean(c)))];
    if (!codes.length) return errorJson(400, "Add one or more league codes.", cors);
    if (codes.length > MAX_LEAGUES_PER_ACCOUNT) return errorJson(400, `Up to ${MAX_LEAGUES_PER_ACCOUNT} leagues at a time.`, cors);
    const leagues: LeagueView[] = [];
    const missing: string[] = [];
    for (const code of codes) {
      const rec = await readLeagueFresh(env, kv, code, uid);
      // Only members can see a leaderboard; to anyone else it looks the same as a code that doesn't exist.
      if (!rec || !rec.members[uid]) missing.push(code);
      else leagues.push(await viewLeague(code, rec, uid));
    }
    return json({ leagues, missing }, 200, noStore);
  }

  if (method !== "POST") return errorJson(404, "Not found.", cors);
  if (!writeBurst.check(uid, now).ok) return errorJson(429, "Too many requests. Please wait a minute.", { ...cors, "Retry-After": "60" });
  const body = (await readJson(request, 4000)) as Record<string, unknown> | null;
  if (!body) return errorJson(400, "Invalid request.", cors);

  if (path === "/leagues/create") {
    if (!elite) return json({ error: NOT_ELITE, upgrade: true }, 403, cors);
    const name = validateLeagueName(body.name);
    if (!name) return errorJson(400, "League names are 1 to 40 characters.", cors);
    const summary = validateSummary(body.summary);
    if (!summary) return errorJson(400, "Invalid member summary.", cors);
    const daily = await kvCounter(kv, `rl:lgcreate:${new Date(now).toISOString().slice(0, 10)}:${uid}`, CREATES_PER_DAY, 86_400);
    if (!daily.ok) return errorJson(429, `You can create up to ${CREATES_PER_DAY} leagues a day.`, cors);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const code = generateCode();
      if (await kv.get(leagueKey(code))) continue;
      const r = await runLeagueOp(env, kv, code, { op: "create", uid, name, summary, now });
      if (!r.ok || !r.rec) continue;
      return json({ league: await viewLeague(code, r.rec, uid) }, 201, noStore);
    }
    return errorJson(503, "Couldn't create a unique league code. Please try again.", cors);
  }

  if (path === "/leagues/join") {
    const code = normalizeCode(body.code);
    if (!code) return errorJson(400, "League codes are 6 letters/numbers, e.g. K7Q2MX.", cors);
    const summary = validateSummary(body.summary);
    if (!summary) return errorJson(400, "Invalid member summary.", cors);
    const rec = await readLeagueFresh(env, kv, code, uid);
    if (!rec) return errorJson(404, "No league found with that code.", cors);
    if (!rec.members[uid]) {
      // Any plan can join by code. Guard against code-guessing / spam joins with a per-account daily cap.
      if (Object.keys(rec.members).length >= MAX_MEMBERS) return errorJson(409, `This league is full (${MAX_MEMBERS} members).`, cors);
      const daily = await kvCounter(kv, `rl:lgjoin:${new Date(now).toISOString().slice(0, 10)}:${uid}`, JOINS_PER_DAY, 86_400);
      if (!daily.ok) return errorJson(429, `You can join up to ${JOINS_PER_DAY} new leagues a day.`, cors);
    }
    const r = await runLeagueOp(env, kv, code, { op: "join", uid, summary, now });
    if (!r.ok) return errorJson(r.status, r.error, cors);
    return json({ league: await viewLeague(code, r.rec ?? rec, uid) }, 200, noStore);
  }

  if (path === "/leagues/publish") {
    const summary = validateSummary(body.summary);
    if (!summary) return errorJson(400, "Invalid member summary.", cors);
    const raw = Array.isArray(body.codes) ? body.codes : [];
    const codes = [...new Set(raw.map(normalizeCode).filter((c): c is string => Boolean(c)))];
    if (!codes.length || codes.length > MAX_LEAGUES_PER_ACCOUNT) return errorJson(400, `Send 1 to ${MAX_LEAGUES_PER_ACCOUNT} league codes.`, cors);
    const out: Record<PublishOutcome, string[]> = { updated: [], unchanged: [], throttled: [], missing: [] };
    for (const code of codes) out[await publishTo(env, kv, code, uid, summary, now)].push(code);
    return json(out, 200, noStore);
  }

  if (path === "/leagues/leave") {
    const code = normalizeCode(body.code);
    if (!code) return errorJson(400, "Invalid league code.", cors);
    await leaveAllLeagues(env, kv, uid, [code], now);
    return json({ ok: true }, 200, cors);
  }

  return errorJson(404, "Not found.", cors);
}
