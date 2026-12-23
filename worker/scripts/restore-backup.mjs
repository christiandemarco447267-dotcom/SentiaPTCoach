#!/usr/bin/env node
// Admin-only: list and restore an account from the daily backups (src/backups.ts).
// Talks to the Cloudflare API with the owner's credentials; there is no public restore endpoint.
//
//   node scripts/restore-backup.mjs days    <email | uid>             which days hold this account
//   node scripts/restore-backup.mjs show    <email | uid> <YYYY-MM-DD> summary of that day's copy
//   node scripts/restore-backup.mjs restore <email | uid> <YYYY-MM-DD> [--with-log] [--yes]
//
// restore: the account's current copy goes to its backup slot first ("before-restore", so the
// restore itself can be undone from Settings or by restoring again), then that day's copy becomes
// the current one with a new revision and a fresh updatedAt (so signed-in devices adopt it).
// The trade log is kept and merged (later trades come back on load) unless --with-log, which
// also puts back that day's log. Without --yes it only prints what it would do.
//
// Credentials (never printed): CLOUDFLARE_ACCOUNT_ID, and CLOUDFLARE_API_TOKEN (Workers KV edit)
// or CLOUDFLARE_EMAIL + CLOUDFLARE_API_KEY. Namespace: KV_NAMESPACE_ID or the id in wrangler.toml.
// Since Dec 23, 2026 each account's writes go through its AccountVault Durable Object, which keeps
// its own copy: after writing KV the script asks the Worker (POST /admin/account/resync, needs
// SENTIA_ADMIN_TOKEN = the Worker's ADMIN_TOKEN; SENTIA_API defaults to https://api.sentiacoach.com)
// to adopt the restored copy, retrying until KV shows it at the vault's location (up to ~2 minutes).

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const [cmd, who, date, ...flags] = process.argv.slice(2);
const yes = flags.includes("--yes");
const withLog = flags.includes("--with-log");

function fail(msg) {
  console.error(msg);
  process.exit(1);
}
if (!["days", "show", "restore"].includes(cmd ?? "") || !who) fail("Usage: restore-backup.mjs days|show|restore <email | uid> [YYYY-MM-DD] [--with-log] [--yes]");
if (cmd !== "days" && !/^\d{4}-\d{2}-\d{2}$/.test(date ?? "")) fail("Give the backup day as YYYY-MM-DD.");

const account = process.env.CLOUDFLARE_ACCOUNT_ID ?? fail("Set CLOUDFLARE_ACCOUNT_ID.");
const ns = process.env.KV_NAMESPACE_ID ?? readFileSync(join(here, "..", "wrangler.toml"), "utf8").match(/^id\s*=\s*"([0-9a-f]{32})"/m)?.[1] ?? fail("Set KV_NAMESPACE_ID.");
const auth = process.env.CLOUDFLARE_API_TOKEN
  ? { Authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}` }
  : { "X-Auth-Email": process.env.CLOUDFLARE_EMAIL ?? fail("Set CLOUDFLARE_EMAIL + CLOUDFLARE_API_KEY, or CLOUDFLARE_API_TOKEN."), "X-Auth-Key": process.env.CLOUDFLARE_API_KEY ?? "" };
const base = `${process.env.CLOUDFLARE_API_BASE ?? "https://api.cloudflare.com/client/v4"}/accounts/${account}/storage/kv/namespaces/${ns}`;

async function kvGet(key) {
  const res = await fetch(`${base}/values/${encodeURIComponent(key)}`, { headers: auth });
  if (res.status === 404) return null;
  if (!res.ok) fail(`KV read failed (${res.status}) for ${key}`);
  return res.text();
}
async function kvPut(key, value) {
  const res = await fetch(`${base}/values/${encodeURIComponent(key)}`, { method: "PUT", headers: { ...auth, "Content-Type": "text/plain" }, body: value });
  if (!res.ok) fail(`KV write failed (${res.status}) for ${key}`);
}
async function kvList(prefix) {
  const names = [];
  let cursor = "";
  do {
    const res = await fetch(`${base}/keys?prefix=${encodeURIComponent(prefix)}&limit=1000${cursor ? `&cursor=${cursor}` : ""}`, { headers: auth });
    const body = await res.json();
    if (!body.success) fail(`KV list failed (${res.status})`);
    names.push(...body.result.map((k) => k.name));
    cursor = body.result_info?.cursor ?? "";
  } while (cursor);
  return names;
}

async function resolveUid(input) {
  if (!input.includes("@")) return input;
  const email = input.trim().toLowerCase();
  const uid = await kvGet(`acct:email:${createHash("sha256").update(email).digest("hex")}`);
  return uid ?? fail("No account with that email.");
}

/** Mirrors anchorOf() in src/trade-log.ts: what identifies an account copy's lineage. */
function anchorOf(state) {
  const txs = Array.isArray(state.transactions) ? state.transactions : [];
  let ep = null;
  for (const t of txs) {
    if (t.type === "deposit" && (t.note === "Starting balance" || t.note === "Fresh start") && (!ep || Date.parse(t.createdAt) >= Date.parse(ep.createdAt))) ep = t;
  }
  if (ep) return { anchor: String(ep.id), at: ep.createdAt };
  if (txs[0]) return { anchor: String(txs[0].id), at: state.createdAt };
  return { anchor: `empty:${String(state.createdAt ?? "")}`.slice(0, 120), at: state.createdAt };
}

function summary(record) {
  const s = record?.payload?.state;
  if (!s) return "(no readable copy)";
  const trades = (s.transactions ?? []).filter((t) => t.type === "buy" || t.type === "sell").length;
  const holdings = (s.holdings ?? []).map((h) => `${h.symbol} ${h.shares}`).join(", ") || "none";
  return `revision ${record.revision}, saved ${record.savedAt}, cash $${s.cash}, ${trades} trades, holdings: ${holdings}, set up: ${s.profileSetupAt ? "yes" : "no"}`;
}

const uid = await resolveUid(who);
// A deleted account's copies are cut out of the backups and must never come back (backups.ts, bkgone:<uid>).
if (await kvGet(`bkgone:${uid}`)) fail("This account was deleted; its backups were removed and can't be restored.");

if (cmd === "days") {
  const days = [];
  for (const key of (await kvList("bk:")).filter((k) => k.endsWith(":m"))) {
    const m = JSON.parse((await kvGet(key)) ?? "null");
    if (m?.accounts?.[uid] !== undefined) days.push(m.date);
  }
  console.log(days.length ? days.sort().reverse().join("\n") : "No backups hold this account yet (the first runs at 07:17 UTC).");
  process.exit(0);
}

const manifest = JSON.parse((await kvGet(`bk:${date}:m`)) ?? "null") ?? fail(`No backup for ${date}.`);
if (manifest.complete === false) console.log(`Note: the ${date} backup was still running (in steps) when read; not every account may be in it yet.`);
const chunkNo = manifest.accounts?.[uid];
if (chunkNo === undefined) fail(`The ${date} backup doesn't hold this account.`);
const chunk = JSON.parse((await kvGet(`bk:${date}:${chunkNo}`)) ?? "null") ?? fail("Backup chunk missing.");
const saved = chunk[uid];
const current = JSON.parse((await kvGet(`acct:state:${uid}`)) ?? "null");
console.log(`Backup ${date}: ${summary(saved.state)}`);
console.log(`Current:     ${summary(current)}`);
if (cmd === "show") process.exit(0);
if (!saved.state?.payload) fail("That backup has no readable copy to restore.");
if (!yes) {
  console.log(`Dry run. Add --yes to restore${withLog ? " (and the trade log)" : ""}.`);
  process.exit(0);
}

const now = new Date().toISOString();
if (current?.payload) {
  await kvPut(`acct:backup:${uid}`, JSON.stringify({ updatedAt: current.payload.updatedAt, savedAt: now, reason: "before-restore", payload: current.payload }));
}
const payload = { ...saved.state.payload, updatedAt: now, state: { ...saved.state.payload.state, updatedAt: now } };
await kvPut(`acct:state:${uid}`, JSON.stringify({ revision: (current?.revision ?? 0) + 1, updatedAt: now, savedAt: now, payload }));
// Make the restored copy's lineage the account's current one in the trade log, so later saves
// from the app are accepted and trades logged for that lineage merge back in.
const log = withLog && saved.log ? saved.log : (JSON.parse((await kvGet(`acct:log:${uid}`)) ?? "null") ?? { v: 1, updatedAt: now, records: [] });
const { anchor, at } = anchorOf(payload.state);
log.records = log.records.filter((r) => r.id !== `epoch:${anchor}` && r.id !== `reset:${anchor}`);
log.records.push({ k: "reset", id: `reset:${anchor}`, at: now, d: { anchor, reason: "restore" } });
log.records.push({ k: "epoch", id: `epoch:${anchor}`, at: at ?? now, d: { anchor, reason: "restore", adoptedAt: now } });
log.updatedAt = now;
await kvPut(`acct:log:${uid}`, JSON.stringify(log));
console.log(`Restored ${date} as revision ${(current?.revision ?? 0) + 1}. The previous copy is in the backup slot (Settings → Other saved copy).`);

// The account's vault (Durable Object) must adopt the restored copy, or later saves are checked
// against the copy it already holds.
const adminToken = process.env.SENTIA_ADMIN_TOKEN;
if (!adminToken) {
  console.log("Warning: SENTIA_ADMIN_TOKEN is not set, so the account's vault still holds the pre-restore copy. Run again with it set, or the next save from the app resolves it as a conflict (nothing is lost; the other copy goes to the backup slot).");
} else {
  const api = process.env.SENTIA_API ?? "https://api.sentiacoach.com";
  let done = false;
  for (let i = 0; i < 12 && !done; i += 1) {
    const res = await fetch(`${api}/admin/account/resync`, {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ uid, revision: (current?.revision ?? 0) + 1, logAt: log.updatedAt }),
    });
    if (res.ok) done = true;
    else if (res.status === 409) await new Promise((r) => setTimeout(r, 10_000));
    else fail(`Vault resync failed (${res.status}). The restored copy is in KV; run the restore again to retry.`);
  }
  console.log(done ? "The account's vault now holds the restored copy." : "The vault didn't see the restored copy within 2 minutes; run the restore again to retry.");
}
