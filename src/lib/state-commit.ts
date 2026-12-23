// How a change to the account is accepted (F28, Dec 23, 2026). Framework-free and unit-tested; the
// store (store.tsx) calls it for every action and every price update.
//
// Before, every action re-validated the whole account as one unit and every side effect (trade log,
// celebrations, dip tracking, toasts) ran inline in the same call, so a problem in one feature could
// cancel or half-finish an unrelated one: a coaching or challenge section that failed its check
// blocked a trade, and an exception in a celebration after a save made the trade look failed.
// Now:
//   - sections an action doesn't own (badges, dips, reports, snapshots, alerts, watchlist, …) that
//     fail their check are put back to their last good value instead of cancelling the action;
//   - sections the change didn't touch keep their identity, so the cloud save sends only the
//     sections that changed (F27) and screens that read them don't redraw;
//   - side effects run through runIsolated(), so one failing feature is reported and skipped while
//     trading, the portfolio and saving carry on.

import type { AppState } from "./types";

/** The money and ledger: an action that breaks one of these is always refused. */
export const CORE_SECTIONS = [
  "version",
  "cash",
  "holdings",
  "transactions",
  "history",
  "orders",
  "theses",
  "profileName",
  "profile",
  "onboardedAt",
  "profileSetupAt",
  "createdAt",
  "updatedAt",
] as const satisfies readonly (keyof AppState)[];

/** What trades, cash moves and orders own (a failing feature section never cancels them). */
export const TRADING_SECTIONS = ["cash", "holdings", "transactions", "history", "orders", "updatedAt"] as const satisfies readonly (keyof AppState)[];

const CORE = new Set<string>(CORE_SECTIONS);

type Issue = { path: readonly PropertyKey[] };
export type Validate = (state: unknown) => { success: true; data: AppState } | { success: false; error: { issues: readonly Issue[] } };

export type CommitResult = { ok: true; state: AppState; dropped: string[] } | { ok: false; sections: string[] };

/**
 * `parsed` with every section the change didn't touch (same reference in `raw` and `prev`) put back
 * to `prev`'s object. Safe because that section already passed the same check unchanged.
 */
export function keepUnchanged(prev: AppState | null, raw: AppState, parsed: AppState): AppState {
  if (!prev) return parsed;
  let out: Record<string, unknown> | null = null;
  const p = prev as unknown as Record<string, unknown>;
  const r = raw as unknown as Record<string, unknown>;
  const v = parsed as unknown as Record<string, unknown>;
  for (const key of Object.keys(v)) {
    if (r[key] === p[key] && v[key] !== p[key] && p[key] !== undefined) {
      out ??= { ...v };
      out[key] = p[key];
    }
  }
  return (out as unknown as AppState | null) ?? parsed;
}

function failingSections(issues: readonly Issue[]): string[] {
  return [...new Set(issues.map((i) => String(i.path[0] ?? "")))];
}

/**
 * Validate `next` (the result of an action on `prev`). `owns`: the sections this action is about
 * (default: all, the strictest). Failing sections outside `owns` and outside the core are put back
 * to `prev`; the action still fails if anything it owns, or any core section, is invalid.
 */
export function commitState(prev: AppState | null, next: AppState, validate: Validate, owns?: readonly string[]): CommitResult {
  const first = validate(next);
  if (first.success) return { ok: true, state: keepUnchanged(prev, next, first.data), dropped: [] };
  const bad = failingSections(first.error.issues);
  if (!prev || !owns) return { ok: false, sections: bad };
  const own = new Set(owns);
  const blocking = bad.filter((k) => k === "" || own.has(k) || CORE.has(k));
  if (blocking.length) return { ok: false, sections: blocking };
  const repaired = { ...next } as Record<string, unknown>;
  const prevRec = prev as unknown as Record<string, unknown>;
  for (const k of bad) repaired[k] = prevRec[k];
  const second = validate(repaired);
  if (!second.success) return { ok: false, sections: failingSections(second.error.issues) };
  return { ok: true, state: keepUnchanged(prev, repaired as unknown as AppState, second.data), dropped: bad };
}

// ---- isolated side effects ------------------------------------------------------------------

const reported = new Set<string>();
let reporter: (feature: string, error: unknown) => void = () => undefined;

/** Where isolated failures go (the store wires this to error reporting; once per feature per session). */
export function setFeatureErrorReporter(fn: (feature: string, error: unknown) => void): void {
  reporter = fn;
}

/** Run one feature's side effect; a failure is reported once and `fallback` returned, never thrown. */
export function runIsolated<T>(feature: string, fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch (error) {
    if (!reported.has(feature)) {
      reported.add(feature);
      try {
        reporter(feature, error);
      } catch {
        // reporting must never break the caller either
      }
    }
    return fallback;
  }
}

/** Tests only. */
export function resetIsolation(): void {
  reported.clear();
  reporter = () => undefined;
}
