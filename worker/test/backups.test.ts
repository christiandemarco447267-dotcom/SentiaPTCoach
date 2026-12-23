/* eslint-disable @typescript-eslint/no-explicit-any -- loose JSON in tests */
// Dec 23, 2026 assessment fixes for the daily backups: F46 (1,000 KV operations per invocation),
// F47 (size counted in UTF-16 characters instead of stored bytes), F48 (date lookup stopped after
// one page of keys), F49 (purge of a deleted account, including chunks in the older format).
import { describe, expect, it } from "vitest";
import {
  BACKUP_BATCH,
  BACKUP_CHUNK_BYTES,
  backupDaysFor,
  manifestKey,
  purgeAccountFromBackups,
  readAccountBackup,
  removeFromChunk,
  runBackupStep,
  runDailyBackup,
  utf8Bytes,
  type BackupManifest,
} from "../src/backups";
import { FakeKV } from "./helpers";

const NOW = Date.UTC(2026, 11, 23, 8, 0, 0);
const DAY = "2026-12-23";

/** FakeKV with real cursors (1,000-key pages) and a count of every operation, like Cloudflare's per-invocation limit. */
class PagedKV extends FakeKV {
  ops = 0;
  async get(key: string, type?: "json") {
    this.ops += 1;
    return super.get(key, type);
  }
  async put(key: string, value: string) {
    this.ops += 1;
    return super.put(key, value);
  }
  async delete(key: string) {
    this.ops += 1;
    return super.delete(key);
  }
  async list({ prefix = "", limit = 1000, cursor }: { prefix?: string; limit?: number; cursor?: string }) {
    this.ops += 1;
    const all = [...this.store.keys()].filter((k) => k.startsWith(prefix)).sort();
    const start = cursor ? Number(cursor) : 0;
    const keys = all.slice(start, start + Math.min(limit, 1000)).map((name) => ({ name }));
    const end = start + keys.length;
    return end >= all.length ? { keys, list_complete: true, cursor: "" } : { keys, list_complete: false, cursor: String(end) };
  }
}
const asKV = (kv: FakeKV) => kv as unknown as KVNamespace;

function seed(kv: FakeKV, n: number, note = "") {
  for (let i = 0; i < n; i += 1) {
    const uid = `u${String(i).padStart(5, "0")}`;
    const state = { version: 6, updatedAt: "2026-12-22T12:00:00.000Z", cash: 1000 + i, transactions: [], holdings: [], notes: note };
    kv.store.set(`acct:state:${uid}`, JSON.stringify({ revision: 1, updatedAt: state.updatedAt, savedAt: state.updatedAt, payload: { schemaVersion: 6, updatedAt: state.updatedAt, state } }));
    kv.store.set(`acct:log:${uid}`, JSON.stringify({ v: 1, updatedAt: state.updatedAt, records: [] }));
  }
}

describe("F46: a day's backup never needs more than 1,000 KV operations in one invocation", () => {
  it("500 accounts (and 1,200) are backed up in steps, each well under the limit", async () => {
    for (const n of [500, 1200]) {
      const kv = new PagedKV();
      seed(kv, n);
      let step = 0;
      let run;
      do {
        kv.ops = 0;
        run = await runBackupStep(asKV(kv), NOW + step * 15 * 60_000);
        // Before the fix one run read every account: 2 per account + lists + writes = 1,004 at 500 accounts.
        expect(kv.ops).toBeLessThan(1000);
        step += 1;
      } while (!run.complete && step < 50);
      expect(run.complete).toBe(true);
      expect(step).toBe(Math.ceil(n / BACKUP_BATCH));
      const m = JSON.parse(kv.store.get(manifestKey(DAY))!) as BackupManifest;
      expect(Object.keys(m.accounts)).toHaveLength(n);
      expect(((await readAccountBackup(asKV(kv), `u${String(n - 1).padStart(5, "0")}`, DAY)) as any).state.payload.state.cash).toBe(1000 + n - 1);
      // Once complete, a later trigger costs a single read.
      kv.ops = 0;
      await runBackupStep(asKV(kv), NOW + 6 * 3600_000);
      expect(kv.ops).toBe(1);
    }
  });

  it("a step that is still running doesn't publish accounts as backed up before their chunk is written", async () => {
    const kv = new PagedKV();
    seed(kv, BACKUP_BATCH + 5);
    const first = await runBackupStep(asKV(kv), NOW);
    expect(first.complete).toBe(false);
    const m = JSON.parse(kv.store.get(manifestKey(DAY))!) as BackupManifest;
    expect(Object.keys(m.accounts)).toHaveLength(BACKUP_BATCH);
    for (const n of new Set(Object.values(m.accounts))) expect(kv.store.has(`bk:${DAY}:${n}`)).toBe(true);
  });
});

describe("F47: chunks are measured in stored bytes, not characters", () => {
  it("30 text-heavy accounts in a non-Latin script stay under the 25 MiB KV limit per chunk", async () => {
    const kv = new FakeKV();
    // ~300,000 characters of CJK each = ~900 KB stored. 30 of them: ~9 M characters but ~27 MB.
    seed(kv, 30, "学".repeat(300_000));
    const run = await runDailyBackup(asKV(kv), NOW);
    expect(run.accounts).toBe(30);
    let total = 0;
    const chunks = [...kv.store.entries()].filter(([k]) => k.startsWith(`bk:${DAY}:`) && !k.endsWith(":m"));
    for (const [, v] of chunks) {
      const bytes = Buffer.byteLength(v, "utf8");
      total += bytes;
      // Before the fix one 27,337,971-byte chunk was written (counted as 9,337,971 characters).
      expect(bytes).toBeLessThanOrEqual(BACKUP_CHUNK_BYTES);
      expect(bytes).toBeLessThan(26_214_400);
    }
    expect(chunks.length).toBeGreaterThan(1);
    expect(run.bytes).toBe(total);
  });

  it("utf8Bytes counts what KV stores", () => {
    expect(utf8Bytes("abc")).toBe(3);
    expect(utf8Bytes("学")).toBe(3);
    expect(utf8Bytes("😀")).toBe(4);
    expect(utf8Bytes("é")).toBe(2);
  });
});

describe("F48: the date lookup reads every page of keys", () => {
  it("finds a manifest past the first 1,000 keys", async () => {
    const kv = new PagedKV();
    seed(kv, 1);
    for (let i = 0; i < 1001; i += 1) kv.store.set(`bk:2026-12-22:${i}`, "{}");
    kv.store.set(manifestKey("2026-12-22"), JSON.stringify({ date: "2026-12-22", createdAt: "", chunks: 1, bytes: 2, accounts: { u00000: 0 } }));
    // Before the fix: [] (the lookup stopped after one page of 1,000 keys).
    expect(await backupDaysFor(asKV(kv), "u00000")).toEqual(["2026-12-22"]);
  });
});

describe("F49: removing a deleted account from backup chunks", () => {
  it("cuts the first, a middle, the last and the only entry out of a line-format chunk (still valid JSON)", () => {
    const chunk = '{\n"a":{"state":1,"log":null}\n,"b":{"state":2,"log":null}\n,"c":{"state":3,"log":null}\n}';
    for (const [uid, left] of [
      ["a", ["b", "c"]],
      ["b", ["a", "c"]],
      ["c", ["a", "b"]],
    ] as const) {
      const out = removeFromChunk(chunk, uid)!;
      expect(Object.keys(JSON.parse(out))).toEqual(left);
    }
    expect(JSON.parse(removeFromChunk('{\n"a":{"state":1,"log":null}\n}', "a")!)).toEqual({});
    expect(removeFromChunk(chunk, "zz")).toBeNull();
    // An account id that is a prefix of another isn't confused with it.
    expect(Object.keys(JSON.parse(removeFromChunk('{\n"ab":{"state":1}\n,"a":{"state":2}\n}', "a")!))).toEqual(["ab"]);
  });

  it("also purges chunks written before Dec 23, 2026 (single-line JSON)", async () => {
    const kv = new FakeKV();
    kv.store.set(manifestKey("2026-12-20"), JSON.stringify({ date: "2026-12-20", createdAt: "", chunks: 1, bytes: 10, accounts: { gone: 0, kept: 0 } }));
    kv.store.set("bk:2026-12-20:0", JSON.stringify({ gone: { state: { x: 1 }, log: null }, kept: { state: { x: 2 }, log: null } }));
    const r = await purgeAccountFromBackups(asKV(kv), "gone", NOW);
    expect(r).toEqual({ purged: ["2026-12-20"], pending: [] });
    expect(Object.keys(JSON.parse(kv.store.get("bk:2026-12-20:0")!))).toEqual(["kept"]);
    expect(await readAccountBackup(asKV(kv), "gone", "2026-12-20")).toBeNull();
    expect(await readAccountBackup(asKV(kv), "kept", "2026-12-20")).toEqual({ state: { x: 2 }, log: null });
  });

  it("an account deleted while its day is being backed up in steps is cut out by the next step", async () => {
    const kv = new PagedKV();
    seed(kv, BACKUP_BATCH + 5);
    await runBackupStep(asKV(kv), NOW);
    // u00000 was in the first step; delete it now (its state goes, a tombstone is written).
    kv.store.delete("acct:state:u00000");
    await purgeAccountFromBackups(asKV(kv), "u00000", NOW + 60_000);
    // A stale copy re-appearing (e.g. written by a step that raced the deletion) is swept by the next step.
    const m = JSON.parse(kv.store.get(manifestKey(DAY))!) as BackupManifest;
    m.accounts.u00000 = 0;
    kv.store.set(manifestKey(DAY), JSON.stringify(m));
    const chunk = kv.store.get(`bk:${DAY}:0`)!;
    kv.store.set(`bk:${DAY}:0`, chunk.replace("{\n", '{\n"u00000":{"state":{"stale":true},"log":null}\n,'));
    await runBackupStep(asKV(kv), NOW + 15 * 60_000);
    expect(kv.store.get(`bk:${DAY}:0`)!.includes('"u00000"')).toBe(false);
    expect(await backupDaysFor(asKV(kv), "u00000")).toEqual([]);
  });
});
