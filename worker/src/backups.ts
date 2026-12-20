// Daily account backups (cron). Once a day every account's cloud copy and trade log are packed
// into a few large KV values, so a bad sync, a bug or a mistaken restore can be undone from
// any of the last 14 days. Restores are admin-only (worker/scripts/restore-backup.mjs talks to
// the Cloudflare API with the owner's credentials); there is no public endpoint.
//
//   bk:<YYYY-MM-DD>:m    → manifest JSON { date, createdAt, chunks, bytes, accounts: { <uid>: chunk } }
//   bk:<YYYY-MM-DD>:<n>  → chunk JSON   { "<uid>": { "state": <acct:state record>, "log": <acct:log doc> }, ... }
//
// Free-plan budget (Workers Free: 1,000 KV writes, 1,000 deletes, 1,000 lists, 100,000 reads a
// day; 10 ms CPU per run): one list per 1,000 accounts, 2 reads per account, one write per
// ~20 MB chunk plus the manifest, and the deletes of the day that ages out. Values are copied
// as raw text (never parsed), so CPU stays tiny however large the accounts are.

import { seedLogFromState, writeLog } from "./trade-log";

/** 07:17 UTC = 2:17 AM Eastern (3:17 AM in summer), a quiet hour. */
export const BACKUP_CRON = "17 7 * * *";
export const BACKUP_KEEP_DAYS = 14;
/** KV values max out at 25 MiB; stay well under. */
export const BACKUP_CHUNK_BYTES = 20_000_000;
/** Accounts whose trade log is started from their snapshot per run (one write each). */
export const MIGRATE_PER_RUN = 100;

const STATE_PREFIX = "acct:state:";
export const manifestKey = (date: string) => `bk:${date}:m`;
export const chunkKey = (date: string, n: number) => `bk:${date}:${n}`;

export type BackupManifest = { date: string; createdAt: string; chunks: number; bytes: number; accounts: Record<string, number> };
export type BackupRun = { date: string; accounts: number; chunks: number; bytes: number; deleted: number; migrated: number };

/** A stored JSON value embedded as-is; anything that doesn't look like a JSON object is quoted. */
function embed(raw: string | null): string {
  if (raw === null) return "null";
  const t = raw.trim();
  return t.startsWith("{") && t.endsWith("}") ? t : JSON.stringify(raw);
}

async function listAccountIds(kv: KVNamespace): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await kv.list({ prefix: STATE_PREFIX, cursor, limit: 1000 });
    for (const k of page.keys) ids.push(k.name.slice(STATE_PREFIX.length));
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return ids;
}

export async function runDailyBackup(kv: KVNamespace, now: number = Date.now()): Promise<BackupRun> {
  const date = new Date(now).toISOString().slice(0, 10);
  const ids = await listAccountIds(kv);
  const manifest: BackupManifest = { date, createdAt: new Date(now).toISOString(), chunks: 0, bytes: 0, accounts: {} };
  let parts: string[] = [];
  let size = 2;
  let migrated = 0;

  const flush = async () => {
    if (!parts.length) return;
    const body = `{${parts.join(",")}}`;
    await kv.put(chunkKey(date, manifest.chunks), body);
    manifest.bytes += body.length;
    manifest.chunks += 1;
    parts = [];
    size = 2;
  };

  for (const uid of ids) {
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
    if (size + part.length + 1 > BACKUP_CHUNK_BYTES) await flush();
    parts.push(part);
    size += part.length + 1;
    manifest.accounts[uid] = manifest.chunks;
  }
  await flush();
  await kv.put(manifestKey(date), JSON.stringify(manifest));
  const deleted = await pruneBackups(kv, now);
  return { date, accounts: Object.keys(manifest.accounts).length, chunks: manifest.chunks, bytes: manifest.bytes, deleted, migrated };
}

/** Delete backup days older than BACKUP_KEEP_DAYS (today counts as day 1). */
export async function pruneBackups(kv: KVNamespace, now: number): Promise<number> {
  const cutoff = new Date(now - (BACKUP_KEEP_DAYS - 1) * 86_400_000).toISOString().slice(0, 10);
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

/** The backup days that hold this account, newest first (admin tooling and tests). */
export async function backupDaysFor(kv: KVNamespace, uid: string): Promise<string[]> {
  const days: string[] = [];
  const page = await kv.list({ prefix: "bk:", limit: 1000 });
  for (const k of page.keys) {
    if (!k.name.endsWith(":m")) continue;
    const m = (await kv.get(k.name, "json")) as BackupManifest | null;
    if (m && m.accounts[uid] !== undefined) days.push(m.date);
  }
  return days.sort().reverse();
}

/** One account's copy from one day's backup: { state, log } as stored then, or null. */
export async function readAccountBackup(kv: KVNamespace, uid: string, date: string): Promise<{ state: unknown; log: unknown } | null> {
  const m = (await kv.get(manifestKey(date), "json")) as BackupManifest | null;
  const n = m?.accounts[uid];
  if (n === undefined) return null;
  const chunk = (await kv.get(chunkKey(date, n), "json")) as Record<string, { state: unknown; log: unknown }> | null;
  return chunk?.[uid] ?? null;
}
