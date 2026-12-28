// Per-account cloud save: the app's whole versioned state blob, one copy per account,
// plus a single "other copy" backup slot used when two devices disagree.
//
//   acct:state:<uid>   → StateRecord JSON  (revision increases by 1 on every save)
//   acct:backup:<uid>  → BackupRecord JSON (the copy that lost a conflict; restorable in Settings)
//   acct:log:<uid>     → the account's trade log (trade-log.ts): every trade / order / setup as its
//                        own record, checked against each save so a wrong copy can't wipe trades.
//
// Writes are compare-and-set on `revision` so a device can't silently overwrite newer data
// saved by another device: a stale save gets 409 + the current copy and the app decides.
// Since Dec 23, 2026 (F05) every account write runs inside that account's AccountVault Durable
// Object (account-vault.ts), one at a time, which makes the compare-and-set exact; the KV-only
// store below (read-back after write) is the fallback when the binding is missing.

import { SYNC_MAX_BYTES } from "./ledger-core";
import { logKey, type LogDoc } from "./trade-log";
import { cleanBasketDoc, newerBasketDoc, type BasketDocData } from "./basket-doc";

/** Shared with the app (ledger-core.ts), which fits its saves under it. */
export const STATE_MAX_BYTES = SYNC_MAX_BYTES;

export type StatePayload = { schemaVersion: number; updatedAt: string; state: Record<string, unknown>; extras?: Record<string, unknown> };
/** `w`: a random tag of the write that stored this copy (checked after writing, F05). */
export type StateRecord = { revision: number; updatedAt: string; savedAt: string; payload: StatePayload; w?: string };
export type BackupRecord = { updatedAt: string; savedAt: string; reason: string; payload: StatePayload };

export const stateKey = (uid: string) => `acct:state:${uid}`;
export const backupKey = (uid: string) => `acct:backup:${uid}`;


/** Light structural check: the app validates the full schema itself when it loads the copy. */
export function validatePayload(raw: unknown): StatePayload | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const p = raw as Record<string, unknown>;
  const state = p.state;
  if (!state || typeof state !== "object" || Array.isArray(state)) return null;
  const s = state as Record<string, unknown>;
  if (typeof s.version !== "number" || typeof s.updatedAt !== "string" || Number.isNaN(Date.parse(s.updatedAt))) return null;
  let extras = p.extras && typeof p.extras === "object" && !Array.isArray(p.extras) ? (p.extras as Record<string, unknown>) : undefined;
  // The order basket (Dec 28, 2026) is checked here: bad lines dropped, caps applied, an unreadable or
  // oversized basket left out (the rest of the save still goes through).
  if (extras && "basket" in extras) {
    const { basket, ...rest } = extras;
    const clean = cleanBasketDoc(basket);
    extras = clean ? { ...rest, basket: clean } : rest;
    if (!Object.keys(extras).length) extras = undefined;
  }
  return { schemaVersion: s.version, updatedAt: s.updatedAt, state: s, ...(extras ? { extras } : {}) };
}

/**
 * Newest basket wins (Dec 28, 2026): when the account already holds a basket newer than the one in this
 * save, or this save carries none, the account's basket is kept. `kept` = the account's basket replaced
 * the incoming one (the app is told, so the device takes it).
 */
export function keepNewerBasket(payload: StatePayload, existing: StatePayload | null | undefined): { payload: StatePayload; kept: BasketDocData | null } {
  const held = cleanBasketDoc(existing?.extras?.basket);
  if (!held) return { payload, kept: null };
  const incoming = (payload.extras?.basket ?? null) as BasketDocData | null;
  const winner = newerBasketDoc(incoming, held);
  if (winner === incoming) return { payload, kept: null };
  return { payload: { ...payload, extras: { ...payload.extras, basket: held } }, kept: incoming ? held : null };
}

async function readJsonKey<T>(kv: KVNamespace, key: string): Promise<T | null> {
  const raw = await kv.get(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export const readState = (kv: KVNamespace, uid: string) => readJsonKey<StateRecord>(kv, stateKey(uid));
export const readBackup = (kv: KVNamespace, uid: string) => readJsonKey<BackupRecord>(kv, backupKey(uid));


export interface AccountStore {
  /** True when this account's writes run one at a time (the Durable Object): no read-back needed. */
  readonly serialized: boolean;
  readState(): Promise<StateRecord | null>;
  putState(record: StateRecord): Promise<void>;
  readLogRaw(): Promise<string | null>;
  putLog(doc: LogDoc): Promise<void>;
  readBackup(): Promise<BackupRecord | null>;
  putBackup(record: BackupRecord): Promise<void>;
}

function parseRecord<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

/** KV-only store (no Durable Object binding). */
export function kvAccountStore(kv: KVNamespace, uid: string): AccountStore {
  return {
    serialized: false,
    readState: async () => parseRecord<StateRecord>(await kv.get(stateKey(uid))),
    putState: (record) => kv.put(stateKey(uid), JSON.stringify(record)),
    readLogRaw: () => kv.get(logKey(uid)),
    putLog: (doc) => kv.put(logKey(uid), JSON.stringify(doc)),
    readBackup: () => readBackup(kv, uid),
    putBackup: (record) => kv.put(backupKey(uid), JSON.stringify(record)),
  };
}

// ---- compare-and-set save -------------------------------------------------------------------

export type SaveResult = { ok: true; revision: number; savedAt: string } | { ok: false; conflict: StateRecord };

export async function writeBackupIn(store: AccountStore, payload: StatePayload, reason: string, now: number): Promise<BackupRecord> {
  const record: BackupRecord = { updatedAt: payload.updatedAt, savedAt: new Date(now).toISOString(), reason: reason.slice(0, 40), payload };
  await store.putBackup(record);
  return record;
}

/**
 * Save if `baseRevision` matches what's stored (0 = "I believe there's no copy yet").
 * `force` overwrites a mismatched copy but first moves it to the backup slot, so nothing is lost.
 */
export async function saveStateIn(
  store: AccountStore,
  payload: StatePayload,
  baseRevision: number,
  force: boolean,
  now: number,
  known?: { existing: StateRecord | null },
): Promise<SaveResult> {
  const existing = known ? known.existing : await store.readState();
  const currentRevision = existing?.revision ?? 0;
  if (existing && currentRevision !== baseRevision) {
    if (!force) return { ok: false, conflict: existing };
    await writeBackupIn(store, existing.payload, "replaced-by-newer-device", now);
  }
  const w = crypto.randomUUID();
  const record: StateRecord = { revision: currentRevision + 1, updatedAt: payload.updatedAt, savedAt: new Date(now).toISOString(), payload, w };
  await store.putState(record);
  if (!store.serialized) {
    // KV only: two devices can both read revision N and both write N+1; the later write wins. Read
    // it back and report a conflict if another save landed on top. This narrows the race to the
    // read-back window; the Durable Object path closes it.
    const stored = await store.readState();
    if (stored && stored.w !== undefined && stored.w !== w) return { ok: false, conflict: stored };
  }
  return { ok: true, revision: record.revision, savedAt: record.savedAt };
}

/** KV-only wrappers (tests, admin tools). */
export const saveState = (kv: KVNamespace, uid: string, payload: StatePayload, baseRevision: number, force: boolean, now: number, known?: { existing: StateRecord | null }) =>
  saveStateIn(kvAccountStore(kv, uid), payload, baseRevision, force, now, known);
export const writeBackup = (kv: KVNamespace, uid: string, payload: StatePayload, reason: string, now: number) => writeBackupIn(kvAccountStore(kv, uid), payload, reason, now);

export async function deleteAccountState(kv: KVNamespace, uid: string): Promise<void> {
  await kv.delete(stateKey(uid));
  await kv.delete(backupKey(uid));
  await kv.delete(logKey(uid));
}
