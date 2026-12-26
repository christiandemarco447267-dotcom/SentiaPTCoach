// AccountVault: one Durable Object per account (idFromName(uid)) that runs every write to that
// account (cloud save, trade-log append, other-copy backup) one at a time (F05, Dec 23, 2026).
//
// Why: KV has no compare-and-set and is eventually consistent, so two devices saving from the same
// revision could both be told "saved" while only one copy survived. Inside this object the revision
// check and the write happen with nothing else in between, so exactly one of them is confirmed and
// the other gets 409 + the winner's copy (the app keeps its own change in the backup slot or merges).
//
// Storage: the object keeps the account's current copy and trade log in its own (SQLite-backed,
// strongly consistent) storage and writes each change through to KV (acct:state / acct:log), which
// GET /account/state, the daily backups, leagues and the weekly recap keep reading. Its own copy is
// the one writes are checked against, so a lagging KV read can't make it accept a stale save.
// On first use it starts from KV, so accounts saved before Dec 23, 2026 carry over unchanged.
// Values are stored as JSON text in chunks (a Durable Object value is capped at 2 MB; the trade log
// can reach 2 MB).
//
// Internal routes (reachable only through the binding, never from the internet):
//   POST /<uid>/state | /<uid>/log | /<uid>/backup   the account writes (body as the public route)
//   POST /<uid>/wipe     account deletion: drop everything and refuse later writes (410)
//   POST /<uid>/read     the account's current copy and trade log as stored here ({ state, log } JSON text)
//   POST /<uid>/resync   admin restore: drop the cached copy and read KV again once it shows
//                        { revision } (and { logAt } when given); 409 { retry } until it does

import { STATE_MAX_BYTES, backupKey, readBackup, stateKey, type AccountStore, type BackupRecord, type StateRecord } from "./account-state";
import { runAccountWrite, type WriteOp, type WriteResult } from "./account-writes";
import { logKey, logStamp } from "./trade-log";
import type { Env } from "./env";

/** Characters per stored chunk (≤ 2 MB even if every character were stored as UTF-16 surrogates). */
export const CHUNK_CHARS = 450_000;
const UID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const OPS = new Set(["state", "log", "backup", "wipe", "resync", "read"]);
/** After this long, a "deleted" vault whose account still exists is treated as an interrupted deletion. */
export const GONE_RECHECK_MS = 15 * 60_000;

/** The slice of DurableObjectStorage this object uses (also implemented by the tests' fake). */
export interface VaultStorage {
  get<T = unknown>(key: string): Promise<T | undefined>;
  get<T = unknown>(keys: string[]): Promise<Map<string, T>>;
  put<T>(key: string, value: T): Promise<void>;
  put<T>(entries: Record<string, T>): Promise<void>;
  delete(keys: string[]): Promise<number>;
  deleteAll(): Promise<void>;
}

type Meta = { uid: string; init: true; gone?: string };

/** Store a JSON string in chunks under `name:0..n-1` with the count under `name`. */
async function putText(storage: VaultStorage, name: string, text: string | null): Promise<void> {
  const old = (await storage.get<number>(name)) ?? 0;
  if (text === null) {
    await storage.delete([name, ...Array.from({ length: old }, (_, i) => `${name}:${i}`)]);
    return;
  }
  const n = Math.max(1, Math.ceil(text.length / CHUNK_CHARS));
  const entries: Record<string, unknown> = { [name]: n };
  for (let i = 0; i < n; i += 1) entries[`${name}:${i}`] = text.slice(i * CHUNK_CHARS, (i + 1) * CHUNK_CHARS);
  await storage.put(entries);
  if (old > n) await storage.delete(Array.from({ length: old - n }, (_, i) => `${name}:${n + i}`));
}

async function getText(storage: VaultStorage, name: string): Promise<string | null> {
  const n = await storage.get<number>(name);
  if (!n) return null;
  const keys = Array.from({ length: n }, (_, i) => `${name}:${i}`);
  const map = await storage.get<string>(keys);
  let out = "";
  for (const k of keys) {
    const part = map.get(k);
    if (typeof part !== "string") return null;
    out += part;
  }
  return out;
}

function parse<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export class AccountVault {
  private queue: Promise<unknown> = Promise.resolve();
  /** In-memory copies of the stored texts while this instance lives (undefined = not read yet). */
  private mem = new Map<string, string | null>();
  private meta: Meta | null = null;

  constructor(
    private readonly ctx: { storage: VaultStorage },
    private readonly env: Env,
  ) {}

  async fetch(request: Request): Promise<Response> {
    const kv = this.env.SENTIA_KV;
    const [, uid = "", op = ""] = new URL(request.url).pathname.split("/");
    if (!kv || !UID_RE.test(uid) || !OPS.has(op) || request.method !== "POST") return Response.json({ error: "bad request" }, { status: 400 });
    const now = Number(request.headers.get("X-Sentia-Now")) || Date.now();
    // The public route already read and size-checked the body; it is read before taking a turn, so
    // a slow upload never holds up the account's queue.
    const body: unknown = await request.json().catch(() => null);
    const run = this.queue.then(() => this.apply(kv, uid, op, body, now));
    this.queue = run.catch(() => undefined);
    try {
      const result = await run;
      return Response.json(result.body, { status: result.status });
    } catch {
      // Nothing was confirmed; the app keeps its change and tries again.
      this.mem.clear();
      return Response.json({ error: "We couldn't save just now. Your changes are kept on this device; we'll try again." }, { status: 503 });
    }
  }

  private async apply(kv: KVNamespace, uid: string, op: string, body: unknown, now: number): Promise<WriteResult> {
    const storage = this.ctx.storage;
    const meta = await this.loadMeta(kv, uid);
    if (meta.uid !== uid) return { status: 400, body: { error: "bad request" } };
    if (op === "wipe") {
      await storage.deleteAll();
      this.mem.clear();
      this.meta = { uid, init: true, gone: new Date(now).toISOString() };
      await storage.put("meta", this.meta);
      return { status: 200, body: { ok: true } };
    }
    if (meta.gone) {
      // A deletion that stopped after emptying the vault (the account's sign-in record still exists
      // well after it): start again from KV so the account keeps working instead of refusing saves.
      const stale = now - Date.parse(meta.gone) > GONE_RECHECK_MS && (await kv.get(`acct:user:${uid}`)) !== null;
      if (!stale) return { status: 410, body: { error: "This account was deleted." } };
      await storage.deleteAll();
      this.mem.clear();
      this.meta = null;
      await this.loadMeta(kv, uid);
    }
    if (op === "resync") return this.resync(kv, uid, body);
    // GET /account/state (full load): the vault's own copy, never a lagging KV read (Dec 25, 2026).
    if (op === "read") return { status: 200, body: { state: await this.text("state"), log: await this.text("log") } };
    return runAccountWrite(op as WriteOp, body, this.store(kv, uid), now);
  }

  /** First use: start from what KV holds (accounts saved before the vault existed). */
  private async loadMeta(kv: KVNamespace, uid: string): Promise<Meta> {
    if (this.meta) return this.meta;
    const storage = this.ctx.storage;
    const saved = await storage.get<Meta>("meta");
    if (saved) return (this.meta = saved);
    const [state, log] = await Promise.all([kv.get(stateKey(uid)), kv.get(logKey(uid))]);
    await putText(storage, "state", state);
    await putText(storage, "log", log);
    const meta: Meta = { uid, init: true };
    await storage.put("meta", meta);
    this.mem.set("state", state);
    this.mem.set("log", log);
    return (this.meta = meta);
  }

  private async text(name: "state" | "log"): Promise<string | null> {
    if (this.mem.has(name)) return this.mem.get(name) ?? null;
    const value = await getText(this.ctx.storage, name);
    this.mem.set(name, value);
    return value;
  }

  private async write(kv: KVNamespace, name: "state" | "log", key: string, text: string): Promise<void> {
    // The vault's own copy first (it is what later writes are checked against), then KV for readers.
    await putText(this.ctx.storage, name, text);
    this.mem.set(name, text);
    await kv.put(key, text);
  }

  private store(kv: KVNamespace, uid: string): AccountStore {
    return {
      serialized: true,
      readState: async () => parse<StateRecord>(await this.text("state")),
      putState: (record) => this.write(kv, "state", stateKey(uid), JSON.stringify(record)),
      readLogRaw: () => this.text("log"),
      putLog: (doc) => this.write(kv, "log", logKey(uid), JSON.stringify(doc)),
      // The single other-copy slot needs no compare-and-set; it stays in KV only.
      readBackup: () => readBackup(kv, uid),
      putBackup: (record: BackupRecord) => kv.put(backupKey(uid), JSON.stringify(record)),
    };
  }

  /** Admin restore wrote KV directly: adopt it once KV (as seen from here) shows the restored copy. */
  private async resync(kv: KVNamespace, uid: string, body: unknown): Promise<WriteResult> {
    const want = (body ?? {}) as { revision?: unknown; logAt?: unknown };
    if (typeof want.revision !== "number") return { status: 400, body: { error: "revision required" } };
    const [state, log] = await Promise.all([kv.get(stateKey(uid)), kv.get(logKey(uid))]);
    const record = parse<StateRecord>(state);
    if (record?.revision !== want.revision || (typeof want.logAt === "string" && logStamp(log) !== want.logAt)) {
      return { status: 409, body: { retry: true, seen: record?.revision ?? null } };
    }
    if (state && state.length > STATE_MAX_BYTES * 3) return { status: 413, body: { error: "too large" } };
    await putText(this.ctx.storage, "state", state);
    await putText(this.ctx.storage, "log", log);
    this.mem.set("state", state);
    this.mem.set("log", log);
    return { status: 200, body: { ok: true, revision: record.revision } };
  }
}

// ---- callers ------------------------------------------------------------------------------------

/** Send one account operation to its vault. null when the binding isn't configured (KV-only fallback). */
export async function callVault(env: Env, uid: string, op: WriteOp | "wipe" | "resync" | "read", init: { body: BodyInit | null; headers?: HeadersInit; now: number }): Promise<Response | null> {
  const ns = env.ACCOUNT_VAULT;
  if (!ns) return null;
  const stub = ns.get(ns.idFromName(uid));
  const headers = new Headers(init.headers);
  headers.set("X-Sentia-Now", String(init.now));
  return stub.fetch(`https://vault/${uid}/${op}`, { method: "POST", headers, body: init.body });
}

/**
 * The account's copy and trade log exactly as its vault holds them (null = no vault, or it couldn't
 * answer: the caller reads KV). KV is written through by the vault but its reads can lag a save by up
 * to about a minute at the edge, so a reload right after a save (or an edited trade) would show the
 * older copy and the next save from it would conflict. Page loads read here; quick polls stay on KV.
 */
export async function readVault(env: Env, uid: string, now: number): Promise<{ state: StateRecord | null; logRaw: string | null } | null> {
  const res = await callVault(env, uid, "read", { body: "{}", headers: { "Content-Type": "application/json" }, now }).catch(() => null);
  if (!res || res.status !== 200) return null;
  const body = (await res.json().catch(() => null)) as { state?: unknown; log?: unknown } | null;
  if (!body) return null;
  const state = typeof body.state === "string" ? parse<StateRecord>(body.state) : null;
  return { state, logRaw: typeof body.log === "string" ? body.log : null };
}

/** Account deletion: empty the account's vault and mark it gone (true = done or no vault configured). */
export async function wipeVault(env: Env, uid: string, now: number): Promise<boolean> {
  const res = await callVault(env, uid, "wipe", { body: "{}", headers: { "Content-Type": "application/json" }, now });
  return res === null || res.ok;
}
