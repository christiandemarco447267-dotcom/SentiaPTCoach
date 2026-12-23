// Daily account backups (cron). Every account's cloud copy and trade log are packed into a few
// large KV values once a day, so a bad sync, a bug or a mistaken restore can be undone from any
// of the last 14 days. Restores are admin-only (worker/scripts/restore-backup.mjs talks to the
// Cloudflare API with the owner's credentials); there is no public endpoint.
//
//   bk:<YYYY-MM-DD>:m    → manifest JSON { v, date, createdAt, chunks, bytes, accounts: { <uid>: chunk },
//                                          complete, cursor?, runs, finishedAt? }
//   bk:<YYYY-MM-DD>:<n>  → chunk JSON, one account per line:
//                          {\n"<uid>":{"state":<acct:state>,"log":<acct:log>}\n,"<uid2>":{…}\n}
//   bkgone:<uid>         → tombstone of a deleted account { at, pending: [dates] } (16-day TTL): its
//                          copies can't be read or restored, and days not yet purged are retried.
//
// Limits this is built around (Dec 23, 2026 fixes F46–F49):
// - Cloudflare allows 1,000 KV operations per invocation. A day's backup is therefore done in
//   steps of BACKUP_BATCH accounts (≈2 reads each), one step per cron invocation: the 07:17 UTC
//   and 15-minute triggers each run one step until the manifest says complete (1 read once it is).
//   96 steps a day cover ~19,000 accounts; reads/writes stay inside the free plan's daily budget.
// - KV values max out at 25 MiB (26,214,400 bytes). Chunks are measured in UTF-8 BYTES (not UTF-16
//   characters, which undercount non-Latin text up to 3×) and closed below BACKUP_CHUNK_BYTES.
// - Values are copied as raw text (never parsed), so CPU stays tiny however large the accounts are.
//   One account per line lets a deletion cut an account out of a chunk with plain string search.
// - Older chunks (one long line, written before Dec 23, 2026) are still read and purged (JSON path).

import { seedLogFromState, writeLog } from "./trade-log";

/** 07:17 UTC = 2:17 AM Eastern (3:17 AM in summer), a quiet hour. */
export const BACKUP_CRON = "17 7 * * *";
/** A backup day starts at 07:15 UTC: the 15-minute trigger at 07:15 begins it, the 07:17 trigger is a backstop. */
const START_MS = (7 * 60 + 15) * 60_000;
export const BACKUP_KEEP_DAYS = 14;
/** KV values max out at 25 MiB (26,214,400 bytes); stay well under, counted in bytes. */
export const BACKUP_CHUNK_BYTES = 20_000_000;
/** Accounts per step: ≈2 reads each + 1 list + a few writes, far below 1,000 operations. */
export const BACKUP_BATCH = 200;
/** Accounts whose trade log is started from their snapshot per step (one write each). */
export const MIGRATE_PER_RUN = 25;
/** Tombstones purged per step (a few reads/writes each). */
const PURGE_PER_RUN = 5;
const TOMBSTONE_TTL_S = (BACKUP_KEEP_DAYS + 2) * 86_400;

const STATE_PREFIX = "acct:state:";
export const manifestKey = (date: string) => `bk:${date}:m`;
export const chunkKey = (date: string, n: number) => `bk:${date}:${n}`;
export const tombstoneKey = (uid: string) => `bkgone:${uid}`;

export type BackupManifest = {
  v?: 2;
  date: string;
  createdAt: string;
  chunks: number;
  bytes: number;
  accounts: Record<string, number>;
  /** v2: false while the day is still being backed up in steps. Missing (v1) = complete. */
  complete?: boolean;
  cursor?: string;
  runs?: number;
  finishedAt?: string;
};
export type BackupRun = { date: string; accounts: number; chunks: number; bytes: number; deleted: number; migrated: number; complete: boolean; step: number; purged: number };

const DAY_MS = 86_400_000;
const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);
/** The backup day a moment belongs to (before 07:15 UTC, yesterday's run continues). */
export const backupDayFor = (now: number) => isoDay(now - START_MS);

const ascii = /^[\x00-\x7f]*$/;
const encoder = new TextEncoder();
/** UTF-8 size of a string (what KV stores and limits), cheap for the common all-ASCII case. */
export function utf8Bytes(text: string): number {
  return ascii.test(text) ? text.length : encoder.encode(text).length;
}

/** A stored JSON value embedded as-is, on one line; anything that doesn't look like a JSON object is quoted. */
function embed(raw: string | null): string {
  if (raw === null) return "null";
  const t = raw.trim();
  // A raw newline can only be whitespace in valid JSON, so flattening it keeps the value identical.
  return t.startsWith("{") && t.endsWith("}") ? (t.includes("\n") || t.includes("\r") ? t.replace(/[\r\n]+/g, " ") : t) : JSON.stringify(raw);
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

/** Every key under a prefix, following the cursor past the first 1,000 (F48). */
async function listAll(kv: KVNamespace, prefix: string): Promise<string[]> {
  const names: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await kv.list({ prefix, cursor, limit: 1000 });
    for (const k of page.keys) names.push(k.name);
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return names;
}

/** Dates that have a backup manifest, newest first. */
export async function backupDates(kv: KVNamespace): Promise<string[]> {
  return (await listAll(kv, "bk:"))
    .filter((k) => k.endsWith(":m"))
    .map((k) => k.slice(3, 13))
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
    .sort()
    .reverse();
}

/**
 * One step of the day's backup: up to BACKUP_BATCH accounts after the manifest's cursor, in their own
 * chunk(s). Starts the day's manifest when there is none; does nothing (1 read) once the day is complete.
 */
export async function runBackupStep(kv: KVNamespace, now: number = Date.now()): Promise<BackupRun> {
  const date = backupDayFor(now);
  const existing = await readJsonKey<BackupManifest>(kv, manifestKey(date));
  const manifest: BackupManifest = existing ?? { v: 2, date, createdAt: new Date(now).toISOString(), chunks: 0, bytes: 0, accounts: {}, complete: false, runs: 0 };
  const done = (deleted = 0, migrated = 0, purged = 0): BackupRun => ({
    date,
    accounts: Object.keys(manifest.accounts).length,
    chunks: manifest.chunks,
    bytes: manifest.bytes,
    deleted,
    migrated,
    complete: manifest.complete !== false,
    step: manifest.runs ?? 1,
    purged,
  });
  if (existing && existing.complete !== false) return done();

  const page = await kv.list({ prefix: STATE_PREFIX, cursor: manifest.cursor, limit: BACKUP_BATCH });
  let parts: string[] = [];
  let size = 4; // "{\n" … "\n}"
  let migrated = 0;
  const flush = async () => {
    if (!parts.length) return;
    const body = `{\n${parts.join("\n,")}\n}`;
    await kv.put(chunkKey(date, manifest.chunks), body);
    manifest.bytes += utf8Bytes(body);
    manifest.chunks += 1;
    parts = [];
    size = 4;
  };
  const pendingIds: [string, number][] = [];
  for (const k of page.keys) {
    const uid = k.name.slice(STATE_PREFIX.length);
    const state = await kv.get(`${STATE_PREFIX}${uid}`);
    if (state === null) continue;
    let log = await kv.get(`acct:log:${uid}`);
    if (log === null && migrated < MIGRATE_PER_RUN) {
      // Accounts saved before trade logs existed: start their log from the snapshot (no loss).
      try {
        const rec = JSON.parse(state) as { payload?: { state?: Record<string, unknown> } };
        const doc = seedLogFromState(rec.payload?.state ?? null, now);
        if (doc.records.length) {
          await writeLog(kv, uid, doc);
          log = JSON.stringify(doc);
          migrated += 1;
        }
      } catch {
        // unreadable snapshot: back it up as-is
      }
    }
    const part = `${JSON.stringify(uid)}:{"state":${embed(state)},"log":${embed(log)}}`;
    const bytes = utf8Bytes(part) + 2;
    if (parts.length && size + bytes > BACKUP_CHUNK_BYTES) await flush();
    parts.push(part);
    size += bytes;
    pendingIds.push([uid, manifest.chunks]);
  }
  await flush();
  // An account's chunk number is only final once its chunk was written.
  for (const [uid, n] of pendingIds) manifest.accounts[uid] = n;
  manifest.runs = (manifest.runs ?? 0) + 1;
  if (page.list_complete) {
    manifest.complete = true;
    delete manifest.cursor;
    manifest.finishedAt = new Date(now).toISOString();
  } else {
    manifest.cursor = page.cursor;
  }
  await kv.put(manifestKey(date), JSON.stringify(manifest));
  const deleted = manifest.complete ? await pruneBackups(kv, now) : 0;
  const purged = await sweepTombstones(kv, now, manifest.complete === true);
  return done(deleted, migrated, purged);
}

/**
 * The whole day's backup in one go (tests and the admin tooling; production runs steps across cron
 * invocations so no single one passes 1,000 KV operations).
 */
export async function runDailyBackup(kv: KVNamespace, now: number = Date.now()): Promise<BackupRun> {
  let run = await runBackupStep(kv, now);
  let migrated = run.migrated;
  let deleted = run.deleted;
  for (let i = 0; !run.complete && i < 10_000; i += 1) {
    run = await runBackupStep(kv, now);
    migrated += run.migrated;
    deleted += run.deleted;
  }
  return { ...run, migrated, deleted };
}

/** Is today's backup still running? Reads one key (used by the 15-minute cron to continue it). */
export async function backupInProgress(kv: KVNamespace, now: number): Promise<boolean> {
  const m = await readJsonKey<BackupManifest>(kv, manifestKey(backupDayFor(now)));
  return m !== null && m.complete === false;
}

/** Delete backup days older than BACKUP_KEEP_DAYS (today counts as day 1). */
export async function pruneBackups(kv: KVNamespace, now: number): Promise<number> {
  const cutoff = isoDay(now - START_MS - (BACKUP_KEEP_DAYS - 1) * DAY_MS);
  let deleted = 0;
  let cursor: string | undefined;
  do {
    const page = await kv.list({ prefix: "bk:", cursor, limit: 1000 });
    for (const k of page.keys) {
      const date = k.name.slice(3, 13);
      if (/^\d{4}-\d{2}-\d{2}$/.test(date) && date < cutoff) {
        await kv.delete(k.name);
        deleted += 1;
      }
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return deleted;
}

// ---- deletion: purge + tombstone (F49) ---------------------------------------------------------

/** Cut one account's line out of a chunk. Returns the new chunk text, or null when it isn't there. */
export function removeFromChunk(text: string, uid: string): string | null {
  const key = JSON.stringify(uid);
  if (text.startsWith("{\n")) {
    // Line format: entries start at "\n<key>:" (the first) or "\n,<key>:" (the rest).
    let at = text.indexOf(`\n${key}:`);
    const first = at >= 0;
    if (!first) at = text.indexOf(`\n,${key}:`);
    if (at < 0) return null;
    const end = text.indexOf("\n", at + 1);
    if (end < 0) return null;
    if (first) {
      // Removing the first entry: the next one loses its leading comma.
      const rest = text.slice(end);
      const next = rest.startsWith("\n,") ? `\n${rest.slice(2)}` : rest;
      const out = `${text.slice(0, at)}${next}`;
      return out === "{\n\n}" ? "{}" : out;
    }
    return `${text.slice(0, at)}${text.slice(end)}`;
  }
  // Old single-line chunks (before Dec 23, 2026).
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!(uid in parsed)) return null;
  delete parsed[uid];
  return JSON.stringify(parsed);
}

/** Remove an account from one backup day. True when that day no longer holds it. */
async function purgeDay(kv: KVNamespace, uid: string, date: string): Promise<boolean> {
  const m = await readJsonKey<BackupManifest>(kv, manifestKey(date));
  if (!m) return true; // day already gone
  const n = m.accounts[uid];
  if (n !== undefined) {
    const raw = await kv.get(chunkKey(date, n));
    if (raw !== null) {
      const next = removeFromChunk(raw, uid);
      if (next !== null) {
        await kv.put(chunkKey(date, n), next);
        m.bytes = Math.max(0, m.bytes - (utf8Bytes(raw) - utf8Bytes(next)));
      }
    }
    delete m.accounts[uid];
    await kv.put(manifestKey(date), JSON.stringify(m));
  }
  return true;
}

/**
 * Account deletion: tombstone first (no restore from this moment on), then cut the account out of every
 * backup day. Days that fail stay listed in the tombstone and the backup cron retries them.
 */
export async function purgeAccountFromBackups(kv: KVNamespace, uid: string, now: number): Promise<{ purged: string[]; pending: string[] }> {
  const dates = await backupDates(kv);
  await kv.put(tombstoneKey(uid), JSON.stringify({ at: new Date(now).toISOString(), pending: dates }), { expirationTtl: TOMBSTONE_TTL_S });
  const purged: string[] = [];
  const pending: string[] = [];
  for (const d of dates) {
    const ok = await purgeDay(kv, uid, d).catch(() => false);
    (ok ? purged : pending).push(d);
  }
  await kv.put(tombstoneKey(uid), JSON.stringify({ at: new Date(now).toISOString(), pending }), { expirationTtl: TOMBSTONE_TTL_S });
  return { purged, pending };
}

/**
 * Keep deleted accounts out of the backups: any tombstoned account that shows up in today's manifest
 * (a step that raced the deletion) is cut out, and once a day (the step that completes the day) days
 * a deletion couldn't purge are retried. Bounded: one list, today's manifest, ≤ PURGE_PER_RUN purges.
 */
async function sweepTombstones(kv: KVNamespace, now: number, dayComplete: boolean): Promise<number> {
  const page = await kv.list({ prefix: "bkgone:", limit: 100 });
  if (!page.keys.length) return 0;
  const today = backupDayFor(now);
  const m = await readJsonKey<BackupManifest>(kv, manifestKey(today));
  let done = 0;
  for (const k of page.keys) {
    if (done >= PURGE_PER_RUN) break;
    const uid = k.name.slice("bkgone:".length);
    const inToday = m?.accounts[uid] !== undefined;
    if (!inToday && !dayComplete) continue;
    const t = await readJsonKey<{ at: string; pending?: string[] }>(kv, k.name);
    if (!t) continue;
    const days = [...new Set([...(t.pending ?? []), ...(inToday ? [today] : [])])];
    if (!days.length) continue;
    const left: string[] = [];
    for (const d of days) if (!(await purgeDay(kv, uid, d).catch(() => false))) left.push(d);
    await kv.put(k.name, JSON.stringify({ at: t.at, pending: left }), { expirationTtl: TOMBSTONE_TTL_S });
    done += 1;
  }
  return done;
}

// ---- reading (admin tooling and tests) -----------------------------------------------------------

/** The backup days that hold this account, newest first. Empty for a deleted account. */
export async function backupDaysFor(kv: KVNamespace, uid: string): Promise<string[]> {
  if (await kv.get(tombstoneKey(uid))) return [];
  const days: string[] = [];
  for (const date of await backupDates(kv)) {
    const m = await readJsonKey<BackupManifest>(kv, manifestKey(date));
    if (m && m.accounts[uid] !== undefined) days.push(m.date);
  }
  return days;
}

/** One account's copy from one day's backup: { state, log } as stored then, or null (also for a deleted account). */
export async function readAccountBackup(kv: KVNamespace, uid: string, date: string): Promise<{ state: unknown; log: unknown } | null> {
  if (await kv.get(tombstoneKey(uid))) return null;
  const m = await readJsonKey<BackupManifest>(kv, manifestKey(date));
  const n = m?.accounts[uid];
  if (n === undefined) return null;
  const chunk = await readJsonKey<Record<string, { state: unknown; log: unknown }>>(kv, chunkKey(date, n));
  return chunk?.[uid] ?? null;
}
