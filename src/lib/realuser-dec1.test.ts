import { test } from "node:test";
import assert from "node:assert/strict";
import { knownRevision, saveAccountState, resetRevision } from "./account-sync";
import { toCloudPayload } from "./cloud-sync";
import { createInitialState } from "./storage";
import { must } from "./test-must";

type Call = { url: string; body: Record<string, unknown> | null };

function mockFetch(responses: Array<{ status: number; body: unknown }>, calls: Call[]) {
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null });
    const next = responses.shift() ?? { status: 200, body: { revision: 99 } };
    return new Response(JSON.stringify(next.body), { status: next.status, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

test("a 409 for the very same copy (save landed as the last page closed) adopts the revision without a backup or forced save", async () => {
  const uid = "u_same_copy";
  resetRevision(uid);
  const state = createInitialState();
  const calls: Call[] = [];
  const restore = mockFetch([{ status: 409, body: { error: "conflict", conflict: { revision: 7, payload: toCloudPayload(state) } } }], calls);
  try {
    await saveAccountState(state, uid, "tok", null);
  } finally {
    restore();
  }
  assert.equal(calls.length, 1, "no /account/backup and no forced re-save");
  assert.equal(knownRevision(uid), 7);
});

test("a 409 for an older copy from another device still backs it up and saves this one on top", async () => {
  const uid = "u_older_copy";
  resetRevision(uid);
  const older = { ...createInitialState(), updatedAt: "2026-01-01T00:00:00.000Z" };
  const mine = { ...createInitialState(), updatedAt: "2026-06-01T00:00:00.000Z" };
  const calls: Call[] = [];
  const restore = mockFetch(
    [
      { status: 409, body: { conflict: { revision: 3, payload: toCloudPayload(older) } } },
      { status: 200, body: { ok: true } },
      { status: 200, body: { revision: 4 } },
    ],
    calls,
  );
  try {
    await saveAccountState(mine, uid, "tok", null);
  } finally {
    restore();
  }
  assert.equal(calls.length, 3);
  assert.match(must(calls[1]).url, /\/account\/backup$/);
  assert.equal(must(calls[2]).body?.force, true);
  assert.equal(knownRevision(uid), 4);
});
