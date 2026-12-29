// Per-account trade log: an append-only list of what the user did (each trade / cash move,
// each order version, profile setup, deliberate resets), kept apart from the whole-state copy.
//
//   acct:log:<uid>  → LogDoc JSON (records deduplicated by their client-generated id)
//
// Why: the cloud save is one whole-state snapshot per account. A device holding a wrong copy
// (a fresh demo, an old phone) could once overwrite it and wipe the trades (Dec 18-20, 2026).
// Now every trade also lands here, and the server checks every snapshot against this log:
//   - a snapshot missing logged trades of the same account "lineage" gets them merged back
//     (cash and positions adjusted by each missing trade), on save and on load;
//   - a snapshot from a different lineage (another demo, an older reset) can't replace an
//     account that holds the user's own progress unless the user deliberately reset it
//     ("Fresh start", or a reset record sent by the app).
//
// Budget (Cloudflare Workers Free: 1,000 KV writes/day): the log key is written only when a
// batch brings something new, so a trade costs one extra write; other saves cost none.

import { applyLedgerTx, readHistory, rejectionText, rollActivity, round2, type Rejection } from "./ledger-core";
import { LIMITS } from "./limits";

export const LOG_MAX_RECORDS = 3000;
export const LOG_MAX_BYTES = 2_000_000;
export const RECORDS_PER_REQUEST = 500;

export type LogKind = "tx" | "order" | "profile" | "reset" | "epoch" | "restore";
export type LogRecord = { k: LogKind; id: string; at: string; d: Record<string, unknown> };
export type LogDoc = { v: 1; updatedAt: string; records: LogRecord[] };

export const logKey = (uid: string) => `acct:log:${uid}`;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const isIso = (v: unknown): v is string => typeof v === "string" && v.length <= 40 && !Number.isNaN(Date.parse(v));
const ms = (v: string) => Date.parse(v);
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const ID_RE = /^[A-Za-z0-9_.:-]{1,80}$/;
const TX_TYPES = new Set(["buy", "sell", "deposit", "withdraw", "order", "split"]);
const STARTER_NOTES = new Set(["Starting balance", "Opening position"]);
const EPOCH_NOTES = new Set(["Starting balance", "Fresh start"]);
const FRESH_START = "Fresh start";
const MAX_ORDERS_IN_STATE = 200;

function pick(src: Obj, keys: readonly string[]): Obj {
  const out: Obj = {};
  for (const k of keys) if (src[k] !== undefined) out[k] = src[k];
  return out;
}

const TX_KEYS = ["id", "type", "symbol", "shares", "price", "amount", "realizedGain", "cashAfter", "note", "mood", "dayChange", "thesisId", "plan", "review", "ratio", "edits", "fee", "slippagePct", "orderId", "createdAt"] as const;
const ORDER_KEYS = ["id", "symbol", "side", "type", "shares", "triggerPrice", "status", "createdAt", "updatedAt", "filledAt", "fillPrice", "reason", "plan", "editedAt", "txId"] as const;
const PROFILE_KEYS = ["profileName", "profile", "profileSetupAt", "onboardedAt"] as const;

/** A trade / cash move, as the app stores it (light checks; the app validates the full schema on load). */
export function cleanTx(raw: unknown): Obj | null {
  if (!isObj(raw)) return null;
  const tx = pick(raw, TX_KEYS);
  if (typeof tx.id !== "string" || !ID_RE.test(tx.id)) return null;
  if (typeof tx.type !== "string" || !TX_TYPES.has(tx.type)) return null;
  if (!finite(tx.amount) || tx.amount < 0 || !finite(tx.cashAfter) || tx.cashAfter < 0) return null;
  if (!isIso(tx.createdAt)) return null;
  for (const k of ["shares", "price", "realizedGain", "dayChange", "ratio"]) if (tx[k] !== undefined && !finite(tx[k])) return null;
  if (tx.symbol !== undefined && (typeof tx.symbol !== "string" || tx.symbol.length > LIMITS.symbolMax)) return null;
  if ((tx.type === "buy" || tx.type === "sell" || tx.type === "split") && (typeof tx.symbol !== "string" || !finite(tx.shares) || (tx.shares as number) <= 0)) return null;
  if (tx.type === "split" && (!finite(tx.ratio) || (tx.ratio as number) <= 0)) return null;
  if (tx.edits !== undefined && (!Array.isArray(tx.edits) || tx.edits.length > LIMITS.maxTxEdits)) return null;
  // v8 (Dec 25, 2026): realistic-mode costs and the exact link to the order a trade filled.
  if (tx.fee !== undefined && (!finite(tx.fee) || tx.fee < 0 || tx.fee > LIMITS.commissionMax)) return null;
  if (tx.slippagePct !== undefined && (!finite(tx.slippagePct) || tx.slippagePct < 0 || tx.slippagePct > LIMITS.slippageMaxPct)) return null;
  if (tx.orderId !== undefined && (typeof tx.orderId !== "string" || !ID_RE.test(tx.orderId))) return null;
  if (JSON.stringify(tx).length > 4000) return null;
  return tx;
}

export function cleanOrder(raw: unknown): Obj | null {
  if (!isObj(raw)) return null;
  const o = pick(raw, ORDER_KEYS);
  if (typeof o.id !== "string" || !ID_RE.test(o.id)) return null;
  if (typeof o.symbol !== "string" || o.symbol.length > LIMITS.symbolMax) return null;
  if (o.side !== "buy" && o.side !== "sell") return null;
  if (!finite(o.shares) || !finite(o.triggerPrice)) return null;
  if (!isIso(o.createdAt) || !isIso(o.updatedAt)) return null;
  if (o.txId !== undefined && (typeof o.txId !== "string" || !ID_RE.test(o.txId))) return null;
  if (JSON.stringify(o).length > 4000) return null;
  return o;
}

function cleanProfile(raw: unknown): Obj | null {
  if (!isObj(raw)) return null;
  const p = pick(raw, PROFILE_KEYS);
  const at = isIso(p.profileSetupAt) ? p.profileSetupAt : isIso(p.onboardedAt) ? p.onboardedAt : null;
  if (!at) return null;
  if (JSON.stringify(p).length > 8000) return null;
  return p;
}

/** Validate one record sent by the app (or derived from a snapshot). */
export function cleanRecord(raw: unknown): LogRecord | null {
  if (!isObj(raw)) return null;
  const d = raw.d;
  if (raw.k === "tx") {
    const tx = cleanTx(d);
    return tx ? { k: "tx", id: `tx:${tx.id as string}`, at: tx.createdAt as string, d: tx } : null;
  }
  if (raw.k === "order") {
    const o = cleanOrder(d);
    return o ? { k: "order", id: `order:${o.id as string}`, at: o.updatedAt as string, d: o } : null;
  }
  if (raw.k === "profile") {
    const p = cleanProfile(d);
    if (!p) return null;
    const at = (isIso(p.profileSetupAt) ? p.profileSetupAt : p.onboardedAt) as string;
    return { k: "profile", id: `profile:${at}`, at, d: p };
  }
  if (raw.k === "reset") {
    // The user deliberately replaced the account (reset all data, import a file, start fresh).
    if (!isObj(d) || typeof d.anchor !== "string" || d.anchor.length > 120 || !isIso(raw.at)) return null;
    const reason = typeof d.reason === "string" ? d.reason.replace(/[^a-z-]/g, "").slice(0, 20) : "reset";
    return { k: "reset", id: `reset:${d.anchor}`, at: raw.at, d: { anchor: d.anchor, reason } };
  }
  if (raw.k === "restore") {
    // The user switched to another saved copy (Settings → other saved copy) on purpose (F54): that
    // copy may replace the account even from another lineage, and trades logged between its start
    // (`since`) and the switch (`at`) that it doesn't hold are not merged back into it.
    if (!isObj(d) || typeof d.anchor !== "string" || d.anchor.length > 120 || !isIso(raw.at) || !isIso(d.since)) return null;
    if (ms(d.since) > ms(raw.at)) return null;
    return { k: "restore", id: `restore:${raw.at}:${d.anchor}`.slice(0, 200), at: raw.at, d: { anchor: d.anchor, since: d.since } };
  }
  return null;
}

// ---- reading a snapshot --------------------------------------------------------------------

const txList = (state: Obj): Obj[] => (Array.isArray(state.transactions) ? (state.transactions.filter(isObj) as Obj[]) : []);
const orderList = (state: Obj): Obj[] => (Array.isArray(state.orders) ? (state.orders.filter(isObj) as Obj[]) : []);

/** The deposit that opened the current account (starter demo or a fresh start): the latest one. */
export function epochTx(txs: Obj[]): Obj | null {
  let best: Obj | null = null;
  for (const tx of txs) {
    if (tx.type !== "deposit" || !EPOCH_NOTES.has(String(tx.note ?? "")) || !isIso(tx.createdAt)) continue;
    if (!best || ms(tx.createdAt) >= ms(best.createdAt as string)) best = tx;
  }
  return best;
}

/**
 * What identifies an account copy's "lineage": its opening deposit's id, or (when the oldest
 * trades were trimmed off) its first trade's id, or its creation time when it has no trades.
 * Mirrored by the app (src/lib/trade-log.ts) for the reset records it sends.
 */
export function anchorOf(state: Obj): string {
  const txs = txList(state);
  const ep = epochTx(txs);
  if (ep) return String(ep.id);
  if (txs[0]) return String(txs[0].id);
  return `empty:${String(state.createdAt ?? "")}`.slice(0, 120);
}

/** Dec 29, 2026: the app's one-time "Starter rebalance (20% guide)" sell of the old 25% starter VTI (a plain sell record; not the user's own). */
export const STARTER_REBALANCE_NOTE = "Starter rebalance (20% guide)";
const isOwnTx = (tx: Obj) =>
  !((tx.type === "buy" || tx.type === "deposit") && STARTER_NOTES.has(String(tx.note ?? ""))) && !(tx.type === "sell" && tx.note === STARTER_REBALANCE_NOTE);

/** Records the server can read straight off a snapshot (trades, orders, profile setup). */
export function recordsFromState(state: Obj): LogRecord[] {
  const out: LogRecord[] = [];
  for (const tx of txList(state)) {
    const r = cleanRecord({ k: "tx", d: tx });
    if (r) out.push(r);
  }
  for (const o of orderList(state)) {
    const r = cleanRecord({ k: "order", d: o });
    if (r) out.push(r);
  }
  const p = cleanRecord({ k: "profile", d: state });
  if (p) out.push(p);
  return out;
}

// ---- the log document ------------------------------------------------------------------------

export function emptyLog(now: number): LogDoc {
  return { v: 1, updatedAt: new Date(now).toISOString(), records: [] };
}

export function parseLog(raw: string | null): LogDoc | null {
  if (!raw) return null;
  try {
    const doc = JSON.parse(raw) as LogDoc;
    return doc && doc.v === 1 && Array.isArray(doc.records) ? doc : null;
  } catch {
    return null;
  }
}

/** The log's updatedAt, read off the start of its JSON without parsing the whole document (null = no log). */
export function logStamp(raw: string | null): string | null {
  if (!raw) return null;
  const m = /"updatedAt":"([^"]{1,40})"/.exec(raw.slice(0, 120));
  return m ? (m[1] as string) : null;
}

export async function readLog(kv: KVNamespace, uid: string): Promise<LogDoc | null> {
  return parseLog(await kv.get(logKey(uid)));
}

export async function writeLog(kv: KVNamespace, uid: string, doc: LogDoc): Promise<void> {
  await kv.put(logKey(uid), JSON.stringify(doc));
}

const adoptedAt = (r: LogRecord) => (isIso(r.d.adoptedAt) ? ms(r.d.adoptedAt) : ms(r.at));

/** The epoch record adopted last: which lineage the account currently follows. */
export function currentEpoch(doc: LogDoc): LogRecord | null {
  let best: LogRecord | null = null;
  for (const r of doc.records) if (r.k === "epoch" && (!best || adoptedAt(r) >= adoptedAt(best))) best = r;
  return best;
}

/** `at` = when the lineage started (its opening deposit); `adoptedAt` = when the account switched to it. */
function epochRecord(state: Obj, reason: string, nowIso: string): LogRecord {
  const ep = epochTx(txList(state));
  const anchor = anchorOf(state);
  const at = ep && isIso(ep.createdAt) ? (ep.createdAt as string) : isIso(state.createdAt) ? (state.createdAt as string) : nowIso;
  return { k: "epoch", id: `epoch:${anchor}`, at, d: { anchor, reason, adoptedAt: nowIso } };
}

/**
 * Add records to the log (deduplicated by id). A trade is immutable except for added fields
 * like a post-trade review; an order keeps its newest version. Returns how many changed.
 */
export function appendRecords(doc: LogDoc, records: LogRecord[], now: number): number {
  const index = new Map<string, number>();
  doc.records.forEach((r, i) => index.set(r.id, i));
  let changed = 0;
  for (const rec of records) {
    const i = index.get(rec.id);
    if (i === undefined) {
      index.set(rec.id, doc.records.length);
      doc.records.push(rec);
      changed += 1;
      continue;
    }
    const prev = doc.records[i] as LogRecord;
    if (rec.k === "order" && ms(rec.at) <= ms(prev.at)) continue;
    if (rec.k === "epoch") {
      // Switching back to a lineage seen before: it becomes current again.
      if (adoptedAt(rec) <= adoptedAt(prev)) continue;
      doc.records[i] = { ...prev, d: { ...prev.d, reason: rec.d.reason, adoptedAt: rec.d.adoptedAt } };
      changed += 1;
      continue;
    }
    if (rec.k === "reset" || rec.k === "profile" || rec.k === "restore") continue;
    // Same trade id: the newer values, plus any field added later (e.g. a review). Dec 25, 2026: a
    // trade the user edited (more `edits`) is never undone by a copy from before the edit.
    const editsOf = (d: Obj) => (Array.isArray(d.edits) ? d.edits.length : 0);
    const [base, top] = rec.k === "tx" && editsOf(prev.d) > editsOf(rec.d) ? [rec.d, prev.d] : [prev.d, rec.d];
    const merged = rec.k === "tx" ? (cleanTx({ ...base, ...top }) ?? prev.d) : rec.d;
    if (JSON.stringify(prev.d) === JSON.stringify(merged)) continue;
    doc.records[i] = { ...prev, at: rec.k === "tx" ? prev.at : rec.at, d: merged };
    changed += 1;
  }
  if (changed) {
    trimLog(doc);
    doc.updatedAt = new Date(now).toISOString();
  }
  return changed;
}

/** Keep the log under its caps: drop the oldest records from earlier lineages first, then the oldest. */
function trimLog(doc: LogDoc) {
  const over = () => doc.records.length > LOG_MAX_RECORDS || JSON.stringify(doc).length > LOG_MAX_BYTES;
  if (!over()) return;
  const ep = currentEpoch(doc);
  const cut = ep ? ms(ep.at) : Number.POSITIVE_INFINITY;
  const keepAlways = (r: LogRecord) => r.k === "epoch" || r.k === "reset" || r.k === "profile" || r.k === "restore";
  const old = doc.records.filter((r) => !keepAlways(r) && ms(r.at) < cut).sort((a, b) => ms(a.at) - ms(b.at));
  const drop = new Set<string>();
  for (const r of old) {
    if (doc.records.length - drop.size <= LOG_MAX_RECORDS * 0.9) break;
    drop.add(r.id);
  }
  doc.records = doc.records.filter((r) => !drop.has(r.id));
  if (!over()) return;
  doc.records.sort((a, b) => ms(a.at) - ms(b.at));
  while (over() && doc.records.length) {
    const i = doc.records.findIndex((r) => !keepAlways(r));
    if (i < 0) break;
    doc.records.splice(i, 1);
  }
}

// ---- checking a snapshot against the log -----------------------------------------------------

function hasOwnProgressInLog(doc: LogDoc, since: number): boolean {
  for (const r of doc.records) {
    if (r.k === "profile") return true;
    if (r.k === "tx" && ms(r.at) >= since && isOwnTx(r.d)) return true;
  }
  return false;
}

export type Verdict =
  /** No log yet, or the same lineage: save (after merging any missing logged records). */
  | { kind: "same" }
  /** A deliberate new start (Fresh start / reset record), or the account had nothing of the user's: save. */
  | { kind: "new-epoch"; reason: string }
  /** A different / older copy trying to replace an account with the user's progress: refuse. */
  | { kind: "blocked"; reason: string };

/** Should this incoming snapshot be allowed to become the account's copy? */
export function judgeSnapshot(state: Obj, doc: LogDoc | null): Verdict {
  if (!doc) return { kind: "same" };
  const ep = currentEpoch(doc);
  if (!ep) return { kind: "same" };
  const anchor = anchorOf(state);
  if (anchor === ep.d.anchor) return { kind: "same" };
  const txs = txList(state);
  const epochIn = epochTx(txs);
  const loggedTx = new Set(doc.records.filter((r) => r.k === "tx").map((r) => r.id));
  // The opening deposit was trimmed off a long history: same lineage if it shares logged trades.
  if (!epochIn && txs.length) {
    const since = ms(ep.at);
    const current = new Set(doc.records.filter((r) => r.k === "tx" && ms(r.at) >= since).map((r) => r.id));
    if (txs.some((t) => current.has(`tx:${String(t.id)}`))) return { kind: "same" };
  }
  if (doc.records.some((r) => r.k === "reset" && r.d.anchor === anchor)) return { kind: "new-epoch", reason: "reset" };
  if (doc.records.some((r) => r.k === "restore" && r.d.anchor === anchor)) return { kind: "new-epoch", reason: "restore" };
  if (epochIn && epochIn.note === FRESH_START) {
    const at = ms(epochIn.createdAt as string);
    // A Start fresh made after the account switched to its current history. Its deposit is usually
    // already in the log (the app sends records before the copy), which once made it look like an
    // older history and got the fresh start reverted (found Dec 23, 2026 with F54).
    const switched = ep.d.reason === "restore";
    if ((!loggedTx.has(`tx:${String(epochIn.id)}`) && at >= ms(ep.at)) || at > adoptedAt(ep) || (!switched && at > ms(ep.at))) return { kind: "new-epoch", reason: "fresh-start" };
  }
  // Nothing of the user's in the account yet (an untouched starter demo): any copy may replace it.
  if (!hasOwnProgressInLog(doc, ms(ep.at))) return { kind: "new-epoch", reason: "replaced-untouched" };
  if (epochIn && loggedTx.has(`tx:${String(epochIn.id)}`)) return { kind: "blocked", reason: "older-lineage" };
  return { kind: "blocked", reason: "different-lineage" };
}

// ---- merging logged records back into a snapshot ----------------------------------------------

export type MergeResult = { state: Obj; changed: boolean; addedTx: number; addedOrders: number; restoredProfile: boolean; voidedTx?: number };

const stripUndefined = (o: Obj): Obj => {
  const out: Obj = {};
  for (const [k, v] of Object.entries(o)) if (v !== undefined) out[k] = v;
  return out;
};

/** A trade from the log that is no longer possible is kept as an informational entry that moves nothing. */
function voidedTx(tx: Obj, reason: Rejection, cash: number): Obj {
  const what = tx.type === "sell" ? "sale" : tx.type === "buy" ? "purchase" : tx.type === "withdraw" ? "withdrawal" : String(tx.type);
  const note = `A ${what} from another device wasn't applied: ${rejectionText(reason)}.`.slice(0, 200);
  return { ...tx, type: "order", amount: 0, cashAfter: Math.max(0, cash), note, realizedGain: undefined };
}

const byTime = (a: Obj, b: Obj) => ms(String(a.createdAt)) - ms(String(b.createdAt));

/**
 * Put logged records the snapshot is missing back into it: trades and cash moves of its own
 * lineage (adjusting cash and positions by each), newer order versions, and a profile setup
 * the snapshot lost. Returns the same object when nothing was missing.
 */
export function mergeLogIntoState(state: Obj, doc: LogDoc | null, now: number, newId: () => string = () => crypto.randomUUID()): MergeResult {
  const none: MergeResult = { state, changed: false, addedTx: 0, addedOrders: 0, restoredProfile: false };
  if (!doc || !doc.records.length) return none;
  const txs = txList(state);
  const ep = epochTx(txs);
  const logEpoch = currentEpoch(doc);
  // Only merge into the account's current lineage (never mix two different accounts).
  if (logEpoch && anchorOf(state) !== logEpoch.d.anchor && judgeSnapshot(state, doc).kind !== "same") return none;
  // With its opening deposit present nothing was trimmed; without it, the oldest trades were
  // trimmed at the 1,000-trade cap on purpose, so only trades after the oldest kept one count.
  let since = ep && isIso(ep.createdAt) ? ms(ep.createdAt as string) : logEpoch ? ms(logEpoch.at) : Number.NEGATIVE_INFINITY;
  if (!ep && txs.length) since = Math.max(since, Math.min(...txs.map((t) => (isIso(t.createdAt) ? ms(t.createdAt) : Number.POSITIVE_INFINITY))));
  const have = new Set(txs.map((t) => String(t.id)));
  // Trades the user deliberately rewound past by switching to another saved copy (F54).
  const windows = doc.records.filter((r) => r.k === "restore").map((r) => [ms(String(r.d.since)), ms(r.at)] as const);
  const rewound = (at: number) => windows.some(([from, to]) => at >= from && at <= to);
  const missing = doc.records
    .filter((r) => r.k === "tx" && ms(r.at) >= since && !have.has(String(r.d.id)) && !rewound(ms(r.at)))
    .map((r) => r.d)
    .sort(byTime);

  const next: Obj = { ...state };
  let changed = false;
  let voided = 0;
  if (missing.length && Array.isArray(state.transactions)) {
    // Each missing entry is replayed with the shared ledger rules (ledger-core.ts): a sale of shares
    // this copy no longer holds, or a buy with cash it no longer has, is not applied (it becomes an
    // informational entry), so two devices acting on the same share can never create money (F45).
    let holdings = Array.isArray(state.holdings) ? (state.holdings as Obj[]).map((h) => ({ ...h })) : [];
    let cash = finite(state.cash) ? state.cash : 0;
    const added: Obj[] = [];
    for (const tx of missing) {
      const r = applyLedgerTx<Obj>(cash, holdings, tx, (symbol) => ({ id: newId(), name: symbol, ...(typeof tx.thesisId === "string" ? { thesisId: tx.thesisId } : {}), createdAt: tx.createdAt, updatedAt: tx.createdAt }));
      if (r.ok) {
        cash = r.cash;
        holdings = r.holdings;
        added.push(tx);
      } else {
        voided += 1;
        added.push(stripUndefined(voidedTx(tx, r.reason, cash)));
      }
    }
    next.cash = Math.max(0, round2(cash));
    next.holdings = holdings;
    const merged = [...txs, ...added].sort(byTime);
    // Past 1,000 entries the oldest roll into the account's history (lifetime P/L, journal), as in the app.
    const rolled = rollActivity(merged, readHistory(state.history));
    next.transactions = rolled.transactions;
    if (rolled.transactions !== merged) next.history = rolled.history;
    changed = true;
  }

  let addedOrders = 0;
  if (Array.isArray(state.orders)) {
    const orders = orderList(state).map((o) => ({ ...o }));
    const pos = new Map(orders.map((o, i) => [String(o.id), i]));
    for (const r of doc.records) {
      if (r.k !== "order" || ms(String(r.d.createdAt)) < since || rewound(ms(String(r.d.createdAt)))) continue;
      const i = pos.get(String(r.d.id));
      if (i === undefined) {
        pos.set(String(r.d.id), orders.length);
        orders.push({ ...r.d });
        addedOrders += 1;
      } else if (ms(String(r.d.updatedAt)) > ms(String((orders[i] as Obj).updatedAt))) {
        orders[i] = { ...r.d };
        addedOrders += 1;
      }
    }
    if (addedOrders) {
      orders.sort(byTime);
      next.orders = orders.slice(Math.max(0, orders.length - MAX_ORDERS_IN_STATE));
      changed = true;
    }
  }

  let restoredProfile = false;
  if (!state.profileSetupAt) {
    const prof = doc.records.filter((r) => r.k === "profile" && isIso(r.d.profileSetupAt)).sort((a, b) => ms(b.at) - ms(a.at))[0];
    if (prof) {
      Object.assign(next, prof.d);
      restoredProfile = true;
      changed = true;
    }
  }

  if (!changed) return none;
  const stamp = new Date(Math.max(now, ms(String(state.updatedAt)) + 1)).toISOString();
  next.updatedAt = stamp;
  return { state: next, changed, addedTx: missing.length - voided, addedOrders, restoredProfile, ...(voided ? { voidedTx: voided } : {}) };
}

// ---- a save, end to end ----------------------------------------------------------------------

/** Start a log for an account that has only a snapshot so far (accounts made before Dec 20, 2026). */
export function seedLogFromState(state: Obj | null, now: number): LogDoc {
  const doc = emptyLog(now);
  if (!state) return doc;
  const iso = new Date(now).toISOString();
  appendRecords(doc, [epochRecord(state, "migrated", iso), ...recordsFromState(state)], now);
  return doc;
}

/**
 * Fold a snapshot's own records (and its lineage, when it starts a new one) into the log.
 * Returns how many records changed (0 = the log needn't be written).
 */
export function absorbSnapshot(doc: LogDoc, state: Obj, verdict: Verdict, now: number): number {
  const iso = new Date(now).toISOString();
  const recs = recordsFromState(state);
  if (verdict.kind === "new-epoch" || !currentEpoch(doc)) recs.unshift(epochRecord(state, verdict.kind === "new-epoch" ? verdict.reason : "first-save", iso));
  return appendRecords(doc, recs, now);
}
