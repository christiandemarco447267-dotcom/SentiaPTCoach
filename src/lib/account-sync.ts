// Automatic cloud save for Sentia accounts (Worker backend). Each signed-in account's whole
// app state (the versioned AppState blob, plus the coach conversation) is saved to the Worker
// a few seconds after every change, when the page is hidden/closed, and again when the device
// comes back online. Saves carry the last revision this device saw, so a device can never
// silently overwrite newer progress saved from another device: the newer copy (by updatedAt)
// wins and the other one is kept in the account's backup slot (restorable in Settings).
//
// The decision logic at the top is pure and unit-tested; the store (store.tsx) drives the rest.

import { coachHistoryKey, historyUpdatedAt } from "./coach-history";
import { fromCloudPayload, isRemoteNewer, toCloudPayload } from "./cloud-sync";
import { AccountError, accountApi } from "./sentia-accounts";
import { capSnapshots } from "./benchmark";
import { rollActivity, SYNC_MAX_BYTES } from "./ledger";
import { resetTradeLogCache, tradeLogDeviceKeys } from "./trade-log";
import type { AppState } from "./types";
import { disciplineDaysKey, mergeDisciplineDays, readDisciplineDays } from "./weekly-recap";
import { applyBasketExtra, basketExtra, type BasketDoc } from "./basket";

/** Wait this long after the last change before saving (coalesces bursts of edits). */
export const ACCOUNT_SAVE_DEBOUNCE_MS = 2500;
/** While the tab is visible, check for progress saved on another device this often. */
export const ACCOUNT_POLL_MS = 60_000;
/** After a server error (not offline), try again after this long. */
export const ACCOUNT_RETRY_MS = 30_000;
/** The Worker's cap, in UTF-8 bytes of the (decompressed) request body (shared: ledger-core.ts). */
export const ACCOUNT_STATE_MAX_BYTES = SYNC_MAX_BYTES;
/** Saves are fitted under this (leaves room for the request wrapper). */
export const ACCOUNT_SAVE_BUDGET_BYTES = SYNC_MAX_BYTES - 24_000;
/** Browsers cap keepalive request bodies at 64 KB; bigger saves on exit rely on the device copy. */
export const KEEPALIVE_MAX_BYTES = 60_000;

// ---- pure decisions ----------------------------------------------------------------------

/** Has the guest (demo) workspace been used, or is it just the untouched starting demo? */
export function isMeaningfulGuest(state: AppState | null): boolean {
  if (!state) return false;
  if (state.profileSetupAt) return true;
  return new Date(state.updatedAt).getTime() - new Date(state.createdAt).getTime() > 1000;
}

/** Starter-portfolio writes (seeded demo deposit/buys), mirrored from storage.ts to keep this module light. */
const STARTER_NOTES = new Set(["Starting balance", "Opening position"]);
const STARTER_REBALANCE = "Starter rebalance (20% guide)";

/** A trade or cash move the user made (not one written by the seeded starter portfolio). */
function isOwnTx(tx: AppState["transactions"][number]): boolean {
  if (tx.type === "sell" && tx.note === STARTER_REBALANCE) return false;
  return !((tx.type === "buy" || tx.type === "deposit") && STARTER_NOTES.has(tx.note ?? ""));
}

/** Does this copy hold anything the user did: their profile setup or their own trades? */
export function hasOwnProgress(state: AppState | null): boolean {
  if (!state) return false;
  if (state.profileSetupAt || state.onboardedAt) return true;
  return state.transactions.some(isOwnTx);
}

/** Does this copy hold trades the user placed (worth keeping as a backup)? */
export function hasOwnTrades(state: AppState | null): boolean {
  return Boolean(state?.transactions.some((tx) => (tx.type === "buy" || tx.type === "sell") && isOwnTx(tx)));
}

export type InitialDecision = {
  state: AppState | null;
  /** Where the starting state came from. */
  source: "cloud" | "device" | "guest" | "fresh";
  /** Save `state` to the account right away. */
  push: boolean;
  /** Put this copy in the account's backup slot (the one that lost). */
  backup: AppState | null;
  /** The guest workspace became the account's; clear it from the device once saved. */
  carriedGuest: boolean;
};

/** True when every trade in `older` is also in `newer` (so nothing would be lost by replacing it). */
export function containsAllTrades(newer: AppState, older: AppState): boolean {
  const ids = new Set(newer.transactions.map((t) => t.id));
  return older.transactions.every((t) => ids.has(t.id));
}

/** `winner`, keeping `other`'s profile name when the winner has none (and the avatar color with it). */
export function carryProfileName(winner: AppState, other: AppState | null): AppState {
  if (!other || winner.profileName.trim() || !other.profileName.trim()) return winner;
  return { ...winner, profileName: other.profileName, profile: { ...winner.profile, avatarColor: other.profile.avatarColor } };
}

/**
 * On sign-in (or reload), pick the account's starting state from:
 *  - cloud:   the account's saved copy (null = none yet)
 *  - pending: this account's own unsaved changes left on this device (e.g. closed while offline)
 *  - guest:   the demo workspace on this device
 * Newer wins by updatedAt. An older account copy is kept as a backup only when it has trades this device doesn't.
 */
export function decideInitialState(input: { cloud: AppState | null; pending: AppState | null; guest: AppState | null; fresh: () => AppState }): InitialDecision {
  const { cloud, pending } = input;
  const guest = isMeaningfulGuest(input.guest) ? input.guest : null;

  // This account's own unsaved edits from this device come first when they're newer.
  let base: AppState | null = cloud;
  let source: InitialDecision["source"] = "cloud";
  let push = false;
  let backup: AppState | null = null;
  if (pending && (!cloud || isRemoteNewer(pending, cloud))) {
    base = pending;
    source = "device";
    push = true;
    // Only keep the account copy as a backup when it holds trades this device doesn't have.
    // An older copy of this same account's history (a brand-new account, a save that hadn't
    // landed yet) isn't worth an "Other saved copy" in Settings.
    backup = cloud && !containsAllTrades(pending, cloud) ? cloud : null;
  }

  if (guest) {
    if (!base) return { state: guest, source: "guest", push: true, backup: null, carriedGuest: true };
    // An account that already holds the user's own progress (set up, or traded) is never replaced
    // by this device's demo workspace, however recent: a signed-out phone opens the demo, which
    // asks for setup again, so a "newer" demo is the normal case, not newer progress (Dec 20 bug).
    // The demo stays on the device as demo data; only a demo with real trades goes to the backup slot.
    if (hasOwnProgress(base)) {
      return { state: base, source, push, backup: backup ?? (hasOwnTrades(guest) ? guest : null), carriedGuest: false };
    }
    // The demo wins, but a name saved on the account isn't lost to a demo that has none (F06).
    if (isRemoteNewer(guest, base)) return { state: carryProfileName(guest, base), source: "guest", push: true, backup: base, carriedGuest: true };
    // The account is newer: keep it, and keep the guest copy as the backup too.
    return { state: base, source, push, backup: backup ?? guest, carriedGuest: false };
  }
  if (!base) return { state: input.fresh(), source: "fresh", push: true, backup: null, carriedGuest: false };
  return { state: base, source, push, backup, carriedGuest: false };
}

// ---- payload (state + coach conversation) ----------------------------------------------------

export type AccountPayload = ReturnType<typeof toCloudPayload> & { extras?: { coachHistory?: unknown; discipline?: { days: unknown }; basket?: BasketDoc } };

type KV = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/**
 * The extras saved with the account (coach chat, Discipline Scores) and a cheap key that changes
 * whenever they do. A problem reading either one never fails the account's save (F28).
 */
export function buildExtras(uid: string, storage: KV | null): { extras: AccountPayload["extras"]; key: string } {
  let extras: AccountPayload["extras"];
  let raw: string | null = null;
  try {
    raw = storage?.getItem(coachHistoryKey(`cloud:${uid}`)) ?? null;
    if (raw) extras = { coachHistory: JSON.parse(raw) as unknown };
  } catch {
    // unreadable history isn't worth failing a save over
  }
  // Daily Discipline Scores for the opt-in weekly recap email ("change vs last week"); tiny (≤21 entries).
  let daysText = "";
  try {
    const days = readDisciplineDays(storage, uid);
    if (days.length) {
      extras = { ...extras, discipline: { days } };
      daysText = JSON.stringify(days);
    }
  } catch {
    // same: the account's save goes ahead without them
  }
  // The order basket and its saved baskets (Dec 28, 2026): same basket on every device.
  const basket = basketExtra(storage, uid);
  if (basket.doc) extras = { ...extras, basket: basket.doc };
  return { extras, key: `${raw ?? ""}\u0000${daysText}\u0000${basket.text}` };
}

export function buildPayload(state: AppState, uid: string, storage: KV | null): AccountPayload {
  const payload: AccountPayload = toCloudPayload(state);
  const { extras } = buildExtras(uid, storage);
  if (extras) payload.extras = extras;
  return payload;
}

/**
 * Restore the coach conversation from the account: when this device has none for it, or the
 * account's copy is newer (a chat continued or cleared on another device, F10).
 */
export function applyExtras(payload: unknown, uid: string, storage: KV | null): void {
  const extras = (payload as { extras?: { coachHistory?: unknown; discipline?: { days?: unknown }; basket?: unknown } } | null)?.extras;
  if (extras?.discipline?.days !== undefined) mergeDisciplineDays(storage, uid, extras.discipline.days);
  // Newest basket wins (the device's own change stays when it's the newer one).
  if (extras?.basket !== undefined) applyBasketExtra(storage, uid, extras.basket);
  const history = extras?.coachHistory;
  if (!storage || history === undefined) return;
  const key = coachHistoryKey(`cloud:${uid}`);
  try {
    const local = storage.getItem(key);
    let localAt = 0;
    if (local) {
      try {
        localAt = historyUpdatedAt(JSON.parse(local) as unknown);
      } catch {
        localAt = 0;
      }
    }
    if (!local || historyUpdatedAt(history) > localAt) storage.setItem(key, JSON.stringify(history));
  } catch {
    // ignore
  }
}

// ---- fitting a save under the size limit (F04) -------------------------------------------------

const encoder = typeof TextEncoder !== "undefined" ? new TextEncoder() : null;

/** UTF-8 bytes of a string (what the Worker's limit counts; String.length counts UTF-16 units). */
export function utf8Bytes(text: string): number {
  if (encoder) return encoder.encode(text).byteLength;
  let n = 0;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) {
      n += 4;
      i += 1;
    } else n += 3;
  }
  return n;
}

export type FitResult = { payload: AccountPayload; bytes: number; compacted: boolean };

/**
 * Keep a save under the Worker's limit by trimming what can be rebuilt or summarized, in this
 * order: the oldest coach messages, then performance points (thinned, the index kept), then old
 * past runs' activity rows, then old activity rows (rolled into the lifetime history, so P/L and the
 * journal stay whole), then (last resort) the oldest past runs. Theses,
 * notes, journal entries, positions and cash are never trimmed. `compacted` = something was.
 */
export function fitPayload(payload: AccountPayload, budget: number = ACCOUNT_SAVE_BUDGET_BYTES): FitResult {
  let current = payload;
  let bytes = utf8Bytes(JSON.stringify(current));
  if (bytes <= budget) return { payload: current, bytes, compacted: false };
  const steps: ((p: AccountPayload) => AccountPayload | null)[] = [];
  const history = (current.extras?.coachHistory ?? null) as { v?: number; updatedAt?: number; messages?: unknown[] } | null;
  if (history && Array.isArray(history.messages) && history.messages.length > 0) {
    for (const keep of [50, 20, 0]) {
      steps.push((p) => {
        const h = p.extras?.coachHistory as typeof history;
        if (!h?.messages || h.messages.length <= keep) return null;
        return { ...p, extras: { ...p.extras, coachHistory: { ...h, messages: keep ? h.messages.slice(-keep) : [] } } };
      });
    }
  }
  for (const max of [250, 120, 60]) {
    steps.push((p) => (p.state.snapshots.length > max ? { ...p, state: { ...p.state, snapshots: capSnapshots(p.state.snapshots, max) } } : null));
  }
  // Dec 25, 2026: earlier runs (Change account size) keep their summary, theses and newest entries.
  const pastRuns = (p: AccountPayload) => p.state.pastRuns ?? [];
  for (const keep of [150, 40]) {
    steps.push((p) => {
      const runs = pastRuns(p);
      if (!runs.some((r) => r.transactions.length > keep || r.journal.length > keep || r.snapshots.length > keep / 2)) return null;
      const thinned = runs.map((r) => ({ ...r, transactions: r.transactions.slice(-keep), journal: r.journal.slice(-keep), snapshots: capSnapshots(r.snapshots, Math.max(2, keep / 2)) }));
      return { ...p, state: { ...p.state, pastRuns: thinned } };
    });
  }
  for (const max of [600, 300, 100]) {
    steps.push((p) => {
      if (p.state.transactions.length <= max) return null;
      const rolled = rollActivity(p.state.transactions, p.state.history, max);
      return { ...p, state: { ...p.state, transactions: rolled.transactions, history: rolled.history as AppState["history"] } };
    });
  }
  // Last resort: the oldest past runs (they stay on this device; the newest is kept while it fits).
  for (let i = 0; i < 4; i += 1) {
    steps.push((p) => (pastRuns(p).length > 1 ? { ...p, state: { ...p.state, pastRuns: pastRuns(p).slice(1) } } : null));
  }
  let compacted = false;
  for (const step of steps) {
    const next = step(current);
    if (!next) continue;
    current = next;
    compacted = true;
    bytes = utf8Bytes(JSON.stringify(current));
    if (bytes <= budget) break;
  }
  return { payload: current, bytes, compacted };
}

/** The message for a save that can't be fitted (it stays on this device; no automatic retries). */
export const TOO_LARGE_MESSAGE =
  "Your account is too large to save to the cloud (over 1 MB, mostly long notes or theses). It's kept on this device. Shorten or delete some long notes, or export a backup in Settings.";

// ---- per-account device copy (unsaved changes survive closing the tab offline) -----------------

export const pendingKey = (uid: string) => `sentia.acct.${uid}.pending`;

export function writePending(storage: KV | null, uid: string, state: AppState): void {
  try {
    storage?.setItem(pendingKey(uid), JSON.stringify(state));
  } catch {
    // quota: the in-memory copy and the next successful save still cover it
  }
}

export function readPending(storage: KV | null, uid: string): AppState | null {
  try {
    const raw = storage?.getItem(pendingKey(uid));
    return raw ? fromCloudPayload({ state: JSON.parse(raw) as unknown }) : null;
  } catch {
    return null;
  }
}

/**
 * Clear the device copy, but only if it is exactly the state that was just saved. Compared by
 * content, not by its time: two different edits stamped with the same time must not clear each
 * other (F07).
 */
export function clearPendingIfSaved(storage: KV | null, uid: string, saved: AppState): void {
  try {
    const raw = storage?.getItem(pendingKey(uid));
    if (!raw) return;
    if (raw === JSON.stringify(saved)) storage?.removeItem(pendingKey(uid));
  } catch {
    // ignore
  }
}

/** Do two copies hold the same data? (content, not just the same updatedAt; F07) */
export function sameContent(a: AppState | null, b: AppState | null): boolean {
  if (!a || !b) return a === b;
  if (a.updatedAt !== b.updatedAt) return false;
  return JSON.stringify(toCloudPayload(a).state) === JSON.stringify(toCloudPayload(b).state);
}

/** Everything of this account's kept on the device (removed at sign-out; the cloud copy stays). */
export function accountDeviceKeys(uid: string): string[] {
  return [pendingKey(uid), coachHistoryKey(`cloud:${uid}`), disciplineDaysKey(uid), ...tradeLogDeviceKeys(uid)];
}

export function forgetAccountOnDevice(uid: string, stores: (KV | null)[]): void {
  resetTradeLogCache(uid);
  for (const store of stores) {
    for (const key of accountDeviceKeys(uid)) {
      try {
        store?.removeItem(key);
      } catch {
        // ignore
      }
    }
  }
}

// ---- server calls ---------------------------------------------------------------------------

/**
 * Thrown by save() when the account's copy should replace this device's: the store switches to `remote`.
 *  - "newer":     another device saved newer progress (this copy went to the backup slot)
 *  - "merged":    the server added trades from its trade log that this device didn't have
 *  - "protected": this device's copy was a different account history (e.g. a demo); the server kept the account
 */
export class RemoteNewerError extends Error {
  constructor(
    readonly remote: AppState,
    readonly reason: "newer" | "merged" | "protected" = "newer",
  ) {
    super(reason === "merged" ? "Trades saved on another device were added." : "Newer progress was saved from another device.");
    this.name = "RemoteNewerError";
  }
}

export type RemoteCopy = { exists: boolean; unreadable: boolean; state: AppState | null; revision: number; payload: unknown; logAt?: string };

const revisions = new Map<string, number>();
/** The trade log's stamp this device last saw, per account (F55: the quick check watches it too). */
const logStamps = new Map<string, string>();
export const knownRevision = (uid: string) => revisions.get(uid) ?? 0;
export function resetRevision(uid: string) {
  revisions.delete(uid);
  logStamps.delete(uid);
  lastSent.delete(uid);
  baselines.delete(uid);
}

function noteLogStamp(uid: string, logAt: unknown) {
  if (typeof logAt === "string" && logAt) logStamps.set(uid, logAt);
}

export async function fetchAccountState(uid: string, token: string | null): Promise<RemoteCopy> {
  const res = await accountApi<{ exists: boolean; revision: number; payload?: unknown; logAt?: string }>("/account/state", { token });
  revisions.set(uid, res.revision ?? 0);
  baselines.delete(uid);
  noteLogStamp(uid, res.logAt);
  if (!res.exists) return { exists: false, unreadable: false, state: null, revision: 0, payload: null };
  const state = fromCloudPayload(res.payload);
  return { exists: true, unreadable: !state, state, revision: res.revision, payload: res.payload, logAt: res.logAt };
}

/**
 * Cheap check for progress saved elsewhere; null when nothing changed. "Changed" covers a new
 * save and a new trade in the account's trade log whose full save hasn't landed (F55).
 */
export async function pollAccountState(uid: string, token: string | null): Promise<RemoteCopy | null> {
  const known = knownRevision(uid);
  const log = logStamps.get(uid);
  const query = `known=${known}${log ? `&log=${encodeURIComponent(log)}` : ""}`;
  const res = await accountApi<{ exists: boolean; unchanged?: boolean; revision: number; payload?: unknown; logAt?: string }>(`/account/state?${query}`, { token });
  if (!res.exists || res.unchanged) return null;
  // An older Worker answers a matching revision with the full copy and no log stamp: nothing new.
  if (res.revision === known && res.logAt === undefined) return null;
  const state = fromCloudPayload(res.payload);
  // The caller records the revision only if it adopts this copy (adoptRevision); otherwise the
  // next save still conflicts, so the other device's progress is backed up rather than lost.
  return { exists: true, unreadable: !state, state, revision: res.revision, payload: res.payload, logAt: res.logAt };
}

/** Record that this device now holds the copy saved at `revision` (and the trade log as of `logAt`). */
export function adoptRevision(uid: string, revision: number, logAt?: string) {
  revisions.set(uid, revision);
  noteLogStamp(uid, logAt);
  // The adopted copy isn't one this device sent: the next save is a whole one (F27).
  baselines.delete(uid);
}

export async function saveBackup(state: AppState, uid: string, token: string | null, reason: string, storage: KV | null): Promise<void> {
  await accountApi("/account/backup", { body: { payload: fitPayload(buildPayload(state, uid, storage)).payload, reason }, token });
}

export type BackupInfo = { exists: boolean; updatedAt?: string; savedAt?: string; reason?: string; state?: AppState | null };

export async function fetchBackup(token: string | null): Promise<BackupInfo> {
  const res = await accountApi<{ exists: boolean; updatedAt?: string; savedAt?: string; reason?: string; payload?: unknown }>("/account/backup", { token });
  if (!res.exists) return { exists: false };
  return { exists: true, updatedAt: res.updatedAt, savedAt: res.savedAt, reason: res.reason, state: fromCloudPayload(res.payload) };
}

/**
 * Save the account's state. Resolves when saved. Throws RemoteNewerError when another device
 * saved something newer (this copy is moved to the backup slot first), AccountError otherwise.
 */
export async function saveAccountState(state: AppState, uid: string, token: string | null, storage: KV | null, opts: { keepalive?: boolean } = {}): Promise<void> {
  // F27: when the server holds exactly what this device saved last, send only what changed.
  const delta = await trySectionSave(state, uid, token, storage, opts);
  if (delta === "saved") return;
  baselines.delete(uid);
  const built: AccountPayload = toCloudPayload(state);
  const ex = buildExtras(uid, storage);
  if (ex.extras) built.extras = ex.extras;
  const fit = fitPayload(built);
  const payload = fit.payload;
  // Measured in UTF-8 bytes like the Worker (F04); a save that can't fit isn't retried (F08).
  if (fit.bytes > ACCOUNT_STATE_MAX_BYTES - 2000) throw new AccountError(TOO_LARGE_MESSAGE, 413, { tooLarge: true });
  const base = knownRevision(uid);
  // Nothing new since the last save this device made at this revision: skip the upload (F27).
  const text = JSON.stringify(payload);
  const sent = lastSent.get(uid);
  if (sent && sent.revision === base && sent.text === text) return;
  try {
    const res = await saveRequest<{ revision: number; merged?: boolean; payload?: unknown; basket?: unknown }>({ payload, baseRevision: base }, token, opts.keepalive);
    revisions.set(uid, res.revision);
    if (res.basket !== undefined) applyBasketExtra(storage, uid, res.basket);
    lastSent.set(uid, { revision: res.revision, text });
    if (!res.merged && !fit.compacted) recordBaseline(uid, res.revision, state, payload, ex.key);
    adoptMerged(res, state);
  } catch (error) {
    if (error instanceof RemoteNewerError) throw error;
    if (!(error instanceof AccountError) || error.status !== 409) throw error;
    const body = error.body as { conflict?: { revision: number; payload: unknown }; protected?: boolean } | null;
    const conflict = body?.conflict;
    if (!conflict) throw error;
    applyExtrasBasket(conflict.payload, uid, storage);
    const remote = fromCloudPayload(conflict.payload);
    if (remote && body?.protected) {
      // This device held a different account history (a demo, an older copy): the server kept the
      // account and already put this copy in the backup slot. Show the account.
      revisions.set(uid, conflict.revision);
      throw new RemoteNewerError(remote, "protected");
    }
    if (!remote) {
      // Saved by a newer version of Sentia: never overwrite what this version can't read.
      throw new AccountError("Your account was saved by a newer version of Sentia. Reload the page to update; changes here are kept on this device.", 409);
    }
    if (sameContent(remote, state)) {
      // The same copy already reached the account (e.g. a save sent as the previous page closed
      // landed after this page loaded). Nothing to resolve: adopt its revision, no backup. Checked
      // by content: a different edit stamped with the same time is a real conflict (F07).
      revisions.set(uid, conflict.revision);
      return;
    }
    if (isRemoteNewer(remote, state)) {
      revisions.set(uid, conflict.revision);
      await saveBackup(state, uid, token, "older-device-copy", storage).catch(() => undefined);
      throw new RemoteNewerError(remote);
    }
    // Ours is newer: keep theirs in the backup slot first, then save ours on top of their revision.
    await accountApi("/account/backup", { body: { payload: conflict.payload, reason: "replaced-by-newer-device" }, token });
    let res: { revision: number; merged?: boolean; payload?: unknown; basket?: unknown };
    try {
      res = await saveRequest<{ revision: number; merged?: boolean; payload?: unknown; basket?: unknown }>({ payload, baseRevision: conflict.revision, force: true }, token, false);
    } catch (retryError) {
      const kept = protectedCopy(retryError);
      if (!kept) throw retryError;
      revisions.set(uid, kept.revision);
      throw new RemoteNewerError(kept.state, "protected");
    }
    revisions.set(uid, res.revision);
    if (res.basket !== undefined) applyBasketExtra(storage, uid, res.basket);
    lastSent.set(uid, { revision: res.revision, text });
    if (!res.merged && !fit.compacted) recordBaseline(uid, res.revision, state, payload, ex.key);
    adoptMerged(res, state);
  }
}

/** The basket inside an account copy (a conflict's, a poll's): newest wins on this device. */
export function applyExtrasBasket(payload: unknown, uid: string, storage: KV | null): void {
  const basket = (payload as { extras?: { basket?: unknown } } | null)?.extras?.basket;
  if (basket !== undefined) applyBasketExtra(storage, uid, basket);
}

/** What this device last saved, per account (to skip re-sending an identical copy). */
const lastSent = new Map<string, { revision: number; text: string }>();

// ---- section saves (F27) ---------------------------------------------------------------------
//
// After a whole save the device remembers, per top-level section of the account, the object it sent
// and that object's JSON. The next save compares sections by identity first (the store keeps
// untouched sections as the same object, state-commit.ts) and by JSON only when the identity
// changed, then sends { patch: { set, unset, extras?, length } } for the sections that differ, on
// top of the exact revision it saved. `length` (JSON length of the whole account after the patch)
// lets the server check both sides hold the same copy. Anything unexpected (another device saved,
// a length mismatch, an older Worker that doesn't know patches, a copy near the size limit) falls
// back to the whole-copy save, which keeps every existing conflict rule.

type Section = { ref: unknown; text: string; bytes: number };
type Baseline = { revision: number; sections: Map<string, Section>; extrasKey: string; extrasBytes: number };
const baselines = new Map<string, Baseline>();
/** Off for the rest of the session once a Worker without patch support refuses one. */
let patchSaves = true;
/** Tests only. */
export function resetSectionSaves(): void {
  baselines.clear();
  patchSaves = true;
}
export const hasBaseline = (uid: string) => baselines.has(uid);

const keyLength = (key: string) => JSON.stringify(key).length + 1;

function recordBaseline(uid: string, revision: number, state: AppState, sent: AccountPayload, extrasKey: string): void {
  try {
    const sections = new Map<string, Section>();
    const live = state as unknown as Record<string, unknown>;
    const plain = sent.state as unknown as Record<string, unknown>;
    for (const key of Object.keys(plain)) {
      const text = JSON.stringify(plain[key]);
      sections.set(key, { ref: live[key], text, bytes: utf8Bytes(text) });
    }
    baselines.set(uid, { revision, sections, extrasKey, extrasBytes: sent.extras ? utf8Bytes(JSON.stringify(sent.extras)) : 0 });
  } catch {
    baselines.delete(uid);
  }
}

type Diff = { set: Record<string, unknown>; unset: string[]; extras?: AccountPayload["extras"] | null; extrasKey: string; next: Map<string, Section>; length: number; bytes: number; extrasBytes: number };

/** The sections of `state` that differ from what the server holds; null when the diff can't be trusted. */
function diffSections(bl: Baseline, state: AppState, uid: string, storage: KV | null): Diff | null {
  const live = state as unknown as Record<string, unknown>;
  const set: Record<string, unknown> = {};
  const unset: string[] = [];
  const next = new Map<string, Section>();
  let length = 2;
  let bytes = 0;
  for (const key of Object.keys(live)) {
    const value = live[key];
    if (value === undefined) continue;
    const before = bl.sections.get(key);
    let section: Section;
    if (before && before.ref === value) section = before;
    else {
      const text = JSON.stringify(value);
      if (text === undefined) continue;
      if (before && before.text === text) section = { ...before, ref: value };
      else {
        section = { ref: value, text, bytes: utf8Bytes(text) };
        set[key] = JSON.parse(text) as unknown;
      }
    }
    next.set(key, section);
    length += keyLength(key) + section.text.length;
    bytes += section.bytes;
  }
  for (const key of bl.sections.keys()) if (!next.has(key)) unset.push(key);
  if (next.size > 1) length += next.size - 1;
  const ex = buildExtras(uid, storage);
  let extras: Diff["extras"];
  let extrasBytes = bl.extrasBytes;
  if (ex.key !== bl.extrasKey) {
    extras = ex.extras ?? null;
    extrasBytes = ex.extras ? utf8Bytes(JSON.stringify(ex.extras)) : 0;
  }
  return { set, unset, ...(extras !== undefined ? { extras } : {}), extrasKey: ex.key, next, length, bytes: bytes + extrasBytes + 200, extrasBytes };
}

/** "saved" when the change went up as a section patch (or nothing changed); "full" = do a whole save. */
async function trySectionSave(state: AppState, uid: string, token: string | null, storage: KV | null, opts: { keepalive?: boolean }): Promise<"saved" | "full"> {
  const bl = baselines.get(uid);
  const base = knownRevision(uid);
  if (!patchSaves || !bl || bl.revision !== base) return "full";
  const diff = diffSections(bl, state, uid, storage);
  if (!diff || diff.bytes > ACCOUNT_SAVE_BUDGET_BYTES) return "full";
  if (!Object.keys(diff.set).length && !diff.unset.length && diff.extras === undefined) {
    // Nothing new since the last save at this revision: no upload (F27).
    bl.sections = diff.next;
    return "saved";
  }
  const patch = { set: diff.set, unset: diff.unset, ...(diff.extras !== undefined ? { extras: diff.extras } : {}), length: diff.length };
  try {
    const res = await accountApi<{ revision: number; merged?: boolean; patched?: boolean; payload?: unknown; basket?: unknown }>("/account/state", {
      body: { patch, baseRevision: base },
      token,
      // Browsers cap keepalive bodies at 64 KB; a patch is usually far smaller.
      keepalive: Boolean(opts.keepalive && utf8Bytes(JSON.stringify(patch)) < KEEPALIVE_MAX_BYTES),
    });
    revisions.set(uid, res.revision);
    lastSent.delete(uid);
    if (res.basket !== undefined) applyBasketExtra(storage, uid, res.basket);
    if (res.merged || !res.patched) baselines.delete(uid);
    else baselines.set(uid, { revision: res.revision, sections: diff.next, extrasKey: diff.extrasKey, extrasBytes: diff.extrasBytes });
    adoptMerged(res, state);
    return "saved";
  } catch (error) {
    baselines.delete(uid);
    if (!(error instanceof AccountError)) throw error;
    const body = error.body as { needFull?: boolean } | null;
    // A Worker from before Dec 23, 2026 answers a patch with a plain 400: whole saves from now on.
    if (error.status === 400 && !body?.needFull) patchSaves = false;
    if (error.status === 400 || error.status === 409 || error.status === 412) return "full";
    throw error;
  }
}

/** Gzip is used when the browser can and the Worker understands it (turned off for the session after a refusal). */
let gzipBodies = typeof CompressionStream !== "undefined";
export const GZIP_JSON = "application/vnd.sentia.json+gzip";
/** Bodies smaller than this are sent as plain JSON. */
export const GZIP_MIN_BYTES = 16_000;

export async function gzipJson(text: string): Promise<Uint8Array> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * POST /account/state. Large saves go gzip-compressed (a 140 KB account is ~20 KB on the wire), so
 * a save made as the page closes still fits a keepalive request (F40) and uses less data (F27).
 */
async function saveRequest<T>(body: Record<string, unknown>, token: string | null, keepalive: boolean | undefined): Promise<T> {
  const text = JSON.stringify(body);
  if (!gzipBodies || text.length < GZIP_MIN_BYTES) {
    return accountApi<T>("/account/state", { body, token, keepalive: Boolean(keepalive && utf8Bytes(text) < KEEPALIVE_MAX_BYTES) });
  }
  const zipped = await gzipJson(text);
  try {
    return await accountApi<T>("/account/state", { rawBody: zipped, contentType: GZIP_JSON, token, keepalive: Boolean(keepalive && zipped.byteLength < KEEPALIVE_MAX_BYTES) });
  } catch (error) {
    // A Worker from before Dec 23, 2026 can't read it (400 / 413): send plain JSON from now on.
    if (error instanceof AccountError && (error.status === 400 || error.status === 413 || error.status === 415)) {
      gzipBodies = false;
      return accountApi<T>("/account/state", { body, token, keepalive: Boolean(keepalive && utf8Bytes(text) < KEEPALIVE_MAX_BYTES) });
    }
    throw error;
  }
}

/** A 409 where the server kept the account over this device's different copy. */
function protectedCopy(error: unknown): { revision: number; state: AppState } | null {
  if (!(error instanceof AccountError) || error.status !== 409) return null;
  const body = error.body as { conflict?: { revision: number; payload: unknown }; protected?: boolean } | null;
  if (!body?.protected || !body.conflict) return null;
  const state = fromCloudPayload(body.conflict.payload);
  return state ? { revision: body.conflict.revision, state } : null;
}

/** The server merged logged trades this copy lacked: switch to its copy (already saved). */
function adoptMerged(res: { merged?: boolean; payload?: unknown }, sent: AppState) {
  if (!res.merged) return;
  const merged = fromCloudPayload(res.payload);
  if (merged && merged.updatedAt !== sent.updatedAt) throw new RemoteNewerError(merged, "merged");
}
