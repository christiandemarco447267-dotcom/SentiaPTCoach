// Weekly recap email (opt-in): the Settings toggle's API calls, and the daily Discipline Score
// history the recap uses for "Discipline Score change" (Dec 21, 2026).
//
//   GET  /account/recap            → { enabled, eligible, reason?, email }
//   POST /account/recap { enabled } → same
//
// The Discipline Score is computed on the device (it needs live prices), so the app keeps one score
// per local day for the signed-in account and sends the last 21 days with its normal cloud save
// (payload.extras.discipline). That adds no extra requests or server writes: it rides along with saves
// that happen anyway. Framework-free so it can be unit-tested.
import { localDayKey } from "./market";
import { accountApi, AccountError, currentToken, getSessionSnapshot } from "./sentia-accounts";

export type RecapStatus = { enabled: boolean; eligible: boolean; reason?: string; email?: string };
export type DisciplineDay = { d: string; s: number };

export const DISCIPLINE_DAYS_MAX = 21;
export const disciplineDaysKey = (uid: string) => `sentia.acct.${uid}.disciplineDays`;

type KV = Pick<Storage, "getItem" | "setItem">;

function parseStatus(body: Record<string, unknown>): RecapStatus {
  return {
    enabled: body.enabled === true,
    eligible: body.eligible === true,
    ...(typeof body.reason === "string" ? { reason: body.reason } : {}),
    ...(typeof body.email === "string" ? { email: body.email } : {}),
  };
}

function token(): string {
  const t = currentToken();
  if (!t) throw new AccountError("You're signed out. Sign in to change email settings.", 401);
  return t;
}

/** Settings requests give up after this long, so a switch never stays on "Saving…" (Dec 29, 2026). */
export const RECAP_TIMEOUT_MS = 12_000;

/** `signal` aborted by the caller OR after `ms`, whichever comes first. */
export function timeoutSignal(ms: number, signal?: AbortSignal): AbortSignal {
  const ctrl = new AbortController();
  const id = setTimeout(() => ctrl.abort(), ms);
  const stop = () => {
    clearTimeout(id);
    ctrl.abort();
  };
  if (signal) {
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
  }
  return ctrl.signal;
}

export async function getRecapStatus(signal?: AbortSignal): Promise<RecapStatus> {
  return parseStatus(await accountApi("/account/recap", { token: token(), signal: timeoutSignal(RECAP_TIMEOUT_MS, signal) }));
}

export async function setRecapEnabled(enabled: boolean): Promise<RecapStatus> {
  return parseStatus(await accountApi("/account/recap", { token: token(), body: { enabled }, signal: timeoutSignal(RECAP_TIMEOUT_MS) }));
}

// ---- daily Discipline Score history -----------------------------------------------------

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Valid, de-duplicated (one per day, last wins), oldest-first, at most DISCIPLINE_DAYS_MAX entries. */
export function cleanDays(raw: unknown): DisciplineDay[] {
  if (!Array.isArray(raw)) return [];
  const byDay = new Map<string, number>();
  for (const x of raw) {
    if (!x || typeof x !== "object") continue;
    const { d, s } = x as { d?: unknown; s?: unknown };
    if (typeof d === "string" && DAY_RE.test(d) && typeof s === "number" && Number.isInteger(s) && s >= 0 && s <= 100) byDay.set(d, s);
  }
  return [...byDay.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .slice(-DISCIPLINE_DAYS_MAX)
    .map(([d, s]) => ({ d, s }));
}

export function readDisciplineDays(storage: KV | null, uid: string): DisciplineDay[] {
  try {
    const raw = storage?.getItem(disciplineDaysKey(uid));
    return raw ? cleanDays(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}

/** Record today's score for an account. Writes only when today's value changed. Returns true when it wrote. */
export function recordDisciplineDay(storage: KV | null, uid: string, score: number, now: number = Date.now()): boolean {
  if (!storage || !uid || !Number.isFinite(score)) return false;
  const s = Math.max(0, Math.min(100, Math.round(score)));
  const d = localDayKey(new Date(now));
  const days = readDisciplineDays(storage, uid);
  const last = days[days.length - 1];
  if (last && last.d === d && last.s === s) return false;
  const next = cleanDays([...days.filter((x) => x.d !== d), { d, s }]);
  try {
    storage.setItem(disciplineDaysKey(uid), JSON.stringify(next));
    return true;
  } catch {
    return false;
  }
}

/** Browser helper: record for the signed-in Sentia account (guests have no recap, so nothing is kept). */
export function recordDisciplineForSession(score: number): void {
  if (typeof window === "undefined") return;
  const uid = getSessionSnapshot().session?.account.id;
  if (!uid) return;
  try {
    recordDisciplineDay(window.localStorage, uid, score);
  } catch {
    // storage blocked: the recap just shows the score without a change
  }
}

/** Merge another device's history into this one (both keep the union; this device wins on the same day). */
export function mergeDisciplineDays(storage: (KV & Pick<Storage, "getItem">) | null, uid: string, remote: unknown): void {
  if (!storage) return;
  const theirs = cleanDays(remote);
  if (!theirs.length) return;
  const mine = readDisciplineDays(storage, uid);
  const merged = cleanDays([...theirs, ...mine]);
  try {
    storage.setItem(disciplineDaysKey(uid), JSON.stringify(merged));
  } catch {
    // ignore
  }
}
