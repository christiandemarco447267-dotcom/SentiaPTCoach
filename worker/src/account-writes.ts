// The account writes (cloud save, trade-log append, other-copy backup) in one place, run against an
// AccountStore. Two stores exist:
//
//   - the AccountVault Durable Object (account-vault.ts): one object per account runs that account's
//     writes one at a time, so of two saves made from the same revision exactly one is told "saved"
//     and the other gets 409 + the winner's copy (F05, Dec 23, 2026). It keeps its own strongly
//     consistent copy and writes every change through to KV, which the reads, the daily backups,
//     leagues and the weekly recap keep using.
//   - plain KV (kvAccountStore), used only when the Durable Object binding is missing (local tests,
//     an older deploy): compare-and-set plus a read-back, which narrows the race but isn't a lock.
//
// Saves may be a whole copy ({ payload }) or, since Dec 23, 2026 (F27), only the sections that
// changed ({ patch }) on top of the exact revision the device last saved. A patch that doesn't
// match (another device saved, an unknown base, a length mismatch) gets an answer the app turns into
// a whole-copy save, and an older Worker's 400 does the same, so old and new apps both keep working.

import { keepNewerBasket, saveStateIn, STATE_MAX_BYTES, validatePayload, writeBackupIn, type AccountStore, type StatePayload, type StateRecord } from "./account-state";

export { kvAccountStore, type AccountStore } from "./account-state";
import {
  absorbSnapshot,
  appendRecords,
  cleanRecord,
  judgeSnapshot,
  mergeLogIntoState,
  parseLog,
  RECORDS_PER_REQUEST,
  seedLogFromState,
  type LogDoc,
  type LogRecord,
} from "./trade-log";
import { readJson } from "./http";
import { checkTradeEdits, editProblemText, type EditProblem } from "./edit-check";

// ---- trade log helpers ------------------------------------------------------------------------

export type LoadedLog = LogDoc & { __new?: true };

/** The account's trade log; accounts saved before logs existed get one started from their copy. */
export async function loadLogIn(store: AccountStore, existing: StateRecord | null | undefined, now: number, raw?: string | null): Promise<LoadedLog> {
  const doc = parseLog(raw !== undefined ? raw : await store.readLogRaw());
  if (doc) return doc;
  const record = existing === undefined ? await store.readState() : existing;
  const seeded: LoadedLog = seedLogFromState(record?.payload.state ?? null, now);
  if (seeded.records.length) seeded.__new = true;
  return seeded;
}

export function stripNew(doc: LoadedLog): LogDoc {
  const { __new: _new, ...rest } = doc;
  void _new;
  return rest;
}

/** The payload with any logged trades / orders / setup it lacks merged back in. */
export function mergedPayload(payload: StatePayload, doc: LogDoc, now: number): { payload: StatePayload; merged: boolean } {
  const result = mergeLogIntoState(payload.state, doc, now);
  if (!result.changed) return { payload, merged: false };
  const updatedAt = String(result.state.updatedAt);
  return { payload: { ...payload, updatedAt, state: result.state }, merged: true };
}

// ---- section patches (F27) ----------------------------------------------------------------------

/** Most sections one patch may set or remove (AppState has ~25 top-level sections). */
export const PATCH_MAX_KEYS = 64;
const SECTION_RE = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;

export type StatePatch = {
  /** Sections whose value changed (whole section replaced). */
  set: Record<string, unknown>;
  /** Sections removed. */
  unset: string[];
  /** The whole `extras` (coach chat, discipline days) when it changed; null = remove; absent = unchanged. */
  extras?: Record<string, unknown> | null;
  /** JSON.stringify(state).length after the patch, as the app computed it: a cheap check that both sides hold the same copy. */
  length: number;
};

export function parsePatch(raw: unknown): StatePatch | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const p = raw as Record<string, unknown>;
  const set = p.set;
  if (!set || typeof set !== "object" || Array.isArray(set)) return null;
  const unset = p.unset === undefined ? [] : p.unset;
  if (!Array.isArray(unset)) return null;
  const keys = [...Object.keys(set), ...unset];
  if (keys.length > PATCH_MAX_KEYS || !keys.every((k) => typeof k === "string" && SECTION_RE.test(k))) return null;
  if (typeof p.length !== "number" || !Number.isInteger(p.length) || p.length < 2) return null;
  let extras: StatePatch["extras"];
  if (p.extras === null) extras = null;
  else if (p.extras !== undefined) {
    if (typeof p.extras !== "object" || Array.isArray(p.extras)) return null;
    extras = p.extras as Record<string, unknown>;
  }
  return { set: set as Record<string, unknown>, unset: unset as string[], ...(extras !== undefined ? { extras } : {}), length: p.length };
}

/**
 * The whole copy a patch describes, on top of `existing`; null when it can't be applied exactly
 * (the app then sends the whole copy).
 */
export function applyPatch(existing: StateRecord, patch: StatePatch): { payload: StatePayload; text: string } | null {
  const state: Record<string, unknown> = { ...existing.payload.state };
  for (const k of patch.unset) delete state[k];
  for (const [k, v] of Object.entries(patch.set)) {
    if (v === undefined) delete state[k];
    else state[k] = v;
  }
  const text = JSON.stringify(state);
  if (text.length !== patch.length) return null;
  const extras = patch.extras === undefined ? existing.payload.extras : patch.extras ?? undefined;
  const payload = validatePayload({ state, ...(extras ? { extras } : {}) });
  return payload ? { payload, text } : null;
}

// ---- the three writes -------------------------------------------------------------------------

export type WriteOp = "state" | "log" | "backup";
export type WriteResult = { status: number; body: Record<string, unknown> };

const WRITE_LIMITS: Record<WriteOp, number> = { state: STATE_MAX_BYTES + 2000, log: 600_000, backup: STATE_MAX_BYTES + 2000 };

/** Read a write's body with that write's size cap (null = too large or not JSON). */
export function readWriteBody(op: WriteOp, request: Request): Promise<unknown | null> {
  return readJson(request, WRITE_LIMITS[op]);
}

const TOO_LARGE = "Your saved data is too large to sync (max 1 MB).";
const NEWER = "A newer copy was saved from another device.";
const utf8 = new TextEncoder();

/** `f`: how the edited-trade check reaches the day-range source (tests pass a fake). */
export async function runAccountWrite(op: WriteOp, rawBody: unknown, store: AccountStore, now: number, f: typeof fetch = (...a) => fetch(...a)): Promise<WriteResult> {
  const body = rawBody && typeof rawBody === "object" && !Array.isArray(rawBody) ? (rawBody as Record<string, unknown>) : null;
  if (op === "log") return appendLog(body, store, now, f);
  if (op === "backup") {
    if (!body) return { status: 413, body: { error: TOO_LARGE } };
    const payload = validatePayload(body.payload);
    if (!payload) return { status: 400, body: { error: "Invalid save data." } };
    const reason = typeof body.reason === "string" ? body.reason.replace(/[^a-z0-9-]/gi, "").slice(0, 40) || "other-device" : "other-device";
    const record = await writeBackupIn(store, payload, reason, now);
    return { status: 200, body: { ok: true, updatedAt: record.updatedAt, savedAt: record.savedAt } };
  }
  return saveAccountCopy(body, store, now, f);
}

const splitsIn = (doc: LogDoc, txs: unknown[]): unknown[] => [...txs, ...doc.records.filter((r) => r.k === "tx" && r.d.type === "split").map((r) => r.d)];
const problemList = (problems: EditProblem[]) => problems.map((p) => ({ txId: p.txId, symbol: p.symbol, date: p.date, price: p.price, low: p.low, high: p.high, source: p.source }));

async function appendLog(body: Record<string, unknown> | null, store: AccountStore, now: number, f: typeof fetch): Promise<WriteResult> {
  if (!body || !Array.isArray(body.records)) return { status: 400, body: { error: "Invalid records." } };
  if (body.records.length > RECORDS_PER_REQUEST) return { status: 413, body: { error: `Send at most ${RECORDS_PER_REQUEST} records at a time.` } };
  let records = body.records.map(cleanRecord).filter((r): r is LogRecord => r !== null);
  const doc = await loadLogIn(store, undefined, now);
  // Edited trades must pass the same price rule as in the app (edit-check.ts); failing ones aren't logged.
  const txs = records.filter((r) => r.k === "tx").map((r) => r.d);
  const problems = txs.length ? await checkTradeEdits(txs, doc, splitsIn(doc, txs), f, now) : [];
  if (problems.length) {
    const bad = new Set(problems.map((p) => `tx:${p.txId}`));
    records = records.filter((r) => !bad.has(r.id));
  }
  const changed = appendRecords(doc, records, now);
  if (changed || doc.__new) await store.putLog(stripNew(doc));
  return {
    status: 200,
    body: { ok: true, accepted: records.length, rejected: body.records.length - records.length, changed, ...(problems.length ? { invalidEdits: problemList(problems) } : {}) },
  };
}

async function saveAccountCopy(body: Record<string, unknown> | null, store: AccountStore, now: number, f: typeof fetch): Promise<WriteResult> {
  if (!body) return { status: 413, body: { error: TOO_LARGE } };
  const base = typeof body.baseRevision === "number" && Number.isInteger(body.baseRevision) && body.baseRevision >= 0 ? body.baseRevision : -1;
  if (base < 0) return { status: 400, body: { error: "Invalid save data." } };
  const force = body.force === true;
  const existing = await store.readState();

  let payload: StatePayload | null;
  let patched = false;
  if (body.patch !== undefined && body.payload === undefined) {
    // F27: only the changed sections, on top of the exact revision this device saved last.
    const patch = parsePatch(body.patch);
    if (!patch) return { status: 400, body: { error: "Invalid save data.", needFull: true } };
    if (!existing) return { status: 412, body: { error: "Send the whole copy.", needFull: true } };
    if (existing.revision !== base) {
      const doc = await loadLogIn(store, existing, now);
      if (doc.__new) await store.putLog(stripNew(doc));
      return { status: 409, body: { error: NEWER, ...conflictBody(existing, doc, now) } };
    }
    const applied = applyPatch(existing, patch);
    if (!applied) return { status: 412, body: { error: "Send the whole copy.", needFull: true } };
    if (utf8.encode(applied.text).byteLength > STATE_MAX_BYTES) return { status: 413, body: { error: TOO_LARGE } };
    payload = applied.payload;
    patched = true;
  } else {
    payload = validatePayload(body.payload);
  }
  if (!payload) return { status: 400, body: { error: "Invalid save data." } };
  // Order basket: newest wins between this save and the account (Dec 28, 2026).
  const basket = keepNewerBasket(payload, existing?.payload);
  payload = basket.payload;

  const doc = await loadLogIn(store, existing, now);
  // A copy from another account lineage (a fresh demo, an older phone) never replaces an
  // account holding the user's trades: it's kept in the backup slot and the account wins.
  const verdict = judgeSnapshot(payload.state, doc);
  if (verdict.kind === "blocked" && existing) {
    const prev = await store.readBackup();
    if (prev?.updatedAt !== payload.updatedAt) await writeBackupIn(store, payload, "blocked-overwrite", now);
    if (doc.__new) await store.putLog(stripNew(doc));
    return {
      status: 409,
      body: { error: "This device had a different copy of your account; your saved account was kept.", protected: true, reason: verdict.reason, ...conflictBody(existing, doc, now) },
    };
  }
  if (existing && existing.revision !== base && !force) {
    if (doc.__new) await store.putLog(stripNew(doc));
    return { status: 409, body: { error: NEWER, ...conflictBody(existing, doc, now) } };
  }
  // A copy holding a trade edit that fails the price rule is refused (a modified app can't bypass it).
  const txs = Array.isArray(payload.state.transactions) ? (payload.state.transactions as unknown[]) : [];
  const problems = await checkTradeEdits(txs, doc, splitsIn(doc, txs), f, now);
  const first = problems[0];
  if (first) {
    if (doc.__new) await store.putLog(stripNew(doc));
    return { status: 422, body: { error: editProblemText(first), invalidEdits: problemList(problems) } };
  }
  const view = mergedPayload(payload, doc, now);
  const logChanged = absorbSnapshot(doc, view.payload.state, verdict, now);
  if (logChanged || doc.__new) await store.putLog(stripNew(doc));
  const result = await saveStateIn(store, view.payload, base, force, now, { existing });
  if (!result.ok) return { status: 409, body: { error: NEWER, ...conflictBody(result.conflict, doc, now) } };
  return {
    status: 200,
    body: { ok: true, revision: result.revision, savedAt: result.savedAt, ...(patched ? { patched: true } : {}), ...(basket.kept ? { basket: basket.kept } : {}), ...(view.merged ? { merged: true, payload: view.payload } : {}) },
  };
}

function conflictBody(c: StateRecord, doc: LogDoc, now: number) {
  const view = mergedPayload(c.payload, doc, now);
  return { conflict: { revision: c.revision, updatedAt: view.payload.updatedAt, savedAt: c.savedAt, payload: view.payload } };
}
