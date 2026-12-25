// Trade-by-trade saving (Dec 20, 2026). Besides the whole-account copy (account-sync.ts), every
// trade / cash move, order change and profile setup is sent to the account's server log as its
// own record (idempotent by its id). The server checks every saved copy against that log, so a
// wrong copy (a fresh demo, an old phone) can never wipe trades again: missing trades are merged
// back, and a copy from a different account history is refused.
//
// Offline: new records wait in this device's outbox (with the account's other device data) and
// are sent before the next save, i.e. as soon as the device is back online.

import { AccountError, accountApi } from "./sentia-accounts";
import type { AppState } from "./types";

type KV = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export type LogRecordOut = { k: "tx" | "order" | "profile" | "reset" | "restore"; at?: string; d: Record<string, unknown> };

export const outboxKey = (uid: string) => `sentia.acct.${uid}.outbox`;
export const loggedKey = (uid: string) => `sentia.acct.${uid}.logged`;
/** Records per request (the server accepts up to 500). */
export const LOG_BATCH = 200;
/** How many already-sent record keys this device remembers (older ones are re-sent harmlessly at worst). */
export const LOGGED_KEEP = 3000;
export const OUTBOX_MAX = 2000;

const EPOCH_NOTES = new Set(["Starting balance", "Fresh start"]);

/** Mirrors anchorOf() in worker/src/trade-log.ts: what identifies an account copy's history. */
export function anchorOf(state: Pick<AppState, "transactions" | "createdAt">): string {
  let ep: AppState["transactions"][number] | null = null;
  for (const tx of state.transactions) {
    if (tx.type !== "deposit" || !EPOCH_NOTES.has(tx.note ?? "")) continue;
    if (!ep || Date.parse(tx.createdAt) >= Date.parse(ep.createdAt)) ep = tx;
  }
  if (ep) return ep.id;
  const first = state.transactions[0];
  if (first) return first.id;
  return `empty:${state.createdAt}`.slice(0, 120);
}

export function recordKey(rec: LogRecordOut): string {
  const d = rec.d;
  // Dec 25, 2026: an edited trade is sent again (one record per edit).
  if (rec.k === "tx") return Array.isArray(d.edits) && d.edits.length ? `tx:${String(d.id)}:e${d.edits.length}` : `tx:${String(d.id)}`;
  if (rec.k === "order") return `order:${String(d.id)}:${String(d.updatedAt)}`;
  if (rec.k === "profile") return `profile:${String(d.profileSetupAt ?? d.onboardedAt)}`;
  if (rec.k === "restore") return `restore:${String(rec.at)}:${String(d.anchor)}`;
  return `reset:${String(d.anchor)}`;
}

const plain = <T>(v: T): Record<string, unknown> => JSON.parse(JSON.stringify(v)) as Record<string, unknown>;

/** Every record a state holds: its trades and cash moves, its orders (current version), its setup. */
export function recordsOf(state: AppState): LogRecordOut[] {
  const out: LogRecordOut[] = state.transactions.map((tx) => ({ k: "tx", d: plain(tx) }));
  for (const o of state.orders) out.push({ k: "order", d: plain(o) });
  if (state.profileSetupAt || state.onboardedAt) {
    out.push({ k: "profile", d: plain({ profileName: state.profileName, profile: state.profile, profileSetupAt: state.profileSetupAt, onboardedAt: state.onboardedAt }) });
  }
  return out;
}

// ---- device bookkeeping (outbox + what's already logged) --------------------------------------

const loggedCache = new Map<string, { keys: string[]; set: Set<string> }>();

function readJson<T>(storage: KV | null, key: string, fallback: T): T {
  try {
    const raw = storage?.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(storage: KV | null, key: string, value: unknown) {
  try {
    storage?.setItem(key, JSON.stringify(value));
  } catch {
    // quota: the server also reads trades off each saved copy, so nothing is lost
  }
}

function logged(storage: KV | null, uid: string) {
  let entry = loggedCache.get(uid);
  if (!entry) {
    const keys = readJson<string[]>(storage, loggedKey(uid), []);
    entry = { keys: Array.isArray(keys) ? keys : [], set: new Set(Array.isArray(keys) ? keys : []) };
    loggedCache.set(uid, entry);
  }
  return entry;
}

function remember(storage: KV | null, uid: string, keys: string[]) {
  const entry = logged(storage, uid);
  let added = false;
  for (const k of keys) {
    if (entry.set.has(k)) continue;
    entry.set.add(k);
    entry.keys.push(k);
    added = true;
  }
  if (!added) return;
  if (entry.keys.length > LOGGED_KEEP) {
    const drop = entry.keys.splice(0, entry.keys.length - LOGGED_KEEP);
    for (const k of drop) entry.set.delete(k);
  }
  writeJson(storage, loggedKey(uid), entry.keys);
}

export function readOutbox(storage: KV | null, uid: string): LogRecordOut[] {
  const box = readJson<LogRecordOut[]>(storage, outboxKey(uid), []);
  return Array.isArray(box) ? box : [];
}

/** Mark everything in a copy that came from the account as already logged (no need to resend). */
export function markLogged(storage: KV | null, uid: string, state: AppState | null): void {
  if (state) remember(storage, uid, recordsOf(state).map(recordKey));
}

/** Queue this state's new records (trades, order changes, setup) for the account's log. Returns how many were added. */
export function queueNewRecords(storage: KV | null, uid: string, state: AppState): number {
  const done = logged(storage, uid).set;
  const box = readOutbox(storage, uid);
  const queued = new Set(box.map(recordKey));
  let added = 0;
  for (const rec of recordsOf(state)) {
    const key = recordKey(rec);
    if (done.has(key) || queued.has(key)) continue;
    box.push(rec);
    queued.add(key);
    added += 1;
  }
  if (!added) return 0;
  writeJson(storage, outboxKey(uid), box.slice(Math.max(0, box.length - OUTBOX_MAX)));
  return added;
}

/** The user deliberately replaced the account (reset all data, import): tell the server first. */
export function queueReset(storage: KV | null, uid: string, state: AppState, reason: "reset" | "import" | "resize"): void {
  const box = readOutbox(storage, uid);
  box.push({ k: "reset", at: new Date().toISOString(), d: { anchor: anchorOf(state), reason } });
  writeJson(storage, outboxKey(uid), box.slice(Math.max(0, box.length - OUTBOX_MAX)));
}

/** Where a copy's own history starts: its opening deposit, else its oldest kept entry, else its creation. */
export function historyStart(state: Pick<AppState, "transactions" | "createdAt">): string {
  let ep: string | null = null;
  let oldest: string | null = null;
  for (const tx of state.transactions) {
    if (tx.type === "deposit" && EPOCH_NOTES.has(tx.note ?? "") && (!ep || tx.createdAt > ep)) ep = tx.createdAt;
    if (!oldest || tx.createdAt < oldest) oldest = tx.createdAt;
  }
  return ep ?? oldest ?? state.createdAt;
}

/**
 * The user switched to another saved copy on purpose (F54): tell the server first, so the copy is
 * accepted as the account's (even from another history) and later trades it doesn't hold aren't
 * merged back into it. Those trades stay in the account's log and the swapped-out copy is the backup.
 */
export function queueRestore(storage: KV | null, uid: string, state: AppState, at: string = new Date().toISOString()): void {
  const box = readOutbox(storage, uid);
  box.push({ k: "restore", at, d: { anchor: anchorOf(state), since: historyStart(state) } });
  writeJson(storage, outboxKey(uid), box.slice(Math.max(0, box.length - OUTBOX_MAX)));
}

/**
 * Send the queued records (before the account copy is saved). Network errors throw, so the save
 * waits for the connection like any other; a server without the log yet (404) is skipped.
 */
export async function flushOutbox(uid: string, token: string | null, storage: KV | null, opts: { keepalive?: boolean } = {}): Promise<number> {
  let box = readOutbox(storage, uid);
  let sent = 0;
  while (box.length) {
    const batch = box.slice(0, LOG_BATCH);
    try {
      await accountApi("/account/log", { body: { records: batch }, token, keepalive: Boolean(opts.keepalive && JSON.stringify(batch).length < 60_000) });
    } catch (error) {
      if (error instanceof AccountError && (error.status === 404 || error.status === 405)) return sent;
      throw error;
    }
    remember(storage, uid, batch.map(recordKey));
    sent += batch.length;
    // Re-read: records queued while this batch was in flight stay in the outbox.
    const done = new Set(batch.map(recordKey));
    box = readOutbox(storage, uid).filter((r) => !done.has(recordKey(r)));
    if (box.length) writeJson(storage, outboxKey(uid), box);
    else {
      try {
        storage?.removeItem(outboxKey(uid));
      } catch {
        // ignore
      }
    }
  }
  return sent;
}

/** Device keys of this account's log bookkeeping (removed at sign-out, like the device copy). */
export function tradeLogDeviceKeys(uid: string): string[] {
  return [outboxKey(uid), loggedKey(uid)];
}

/** Forget the in-memory cache (sign-out, tests). */
export function resetTradeLogCache(uid?: string) {
  if (uid) loggedCache.delete(uid);
  else loggedCache.clear();
}
