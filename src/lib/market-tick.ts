// Everything that reacts to a price update, in one pure step:
// fill pending orders → fire price alerts → record a performance snapshot.
//
// Each step gets only the prices it may act on (live-quotes.ts holds the freshness rules):
//  - orders: real, current prices during the regular session (never demo, delayed or saved ones);
//  - alerts: real prices (live or delayed), never simulated ones;
//  - snapshots: the whole set (benchmark.ts keeps demo and real segments apart).
// Each step is checked on its own when `validate` is given: a step whose result would break the
// account's limits (e.g. a fill that needs a 201st holding) is skipped, and the others still apply.
import { checkAlerts, type AlertEvent } from "./alerts";
import { maybeRecordSnapshot } from "./benchmark";
import { canFillOrder, canTriggerAlert, type WorkerMarketState } from "./live-quotes";
import { runFillEngine, type FillEvent } from "./orders";
import type { AppState, Quote } from "./types";

export type TickResult = {
  state: AppState;
  changed: boolean;
  fills: FillEvent[];
  alerts: AlertEvent[];
};

export type TickOptions = {
  /** Exchange session reported with the quotes; orders fill only while it is "open". */
  session?: WorkerMarketState;
  /** Returns the checked state, or null when it breaks the account's rules. */
  validate?: (state: AppState) => AppState | null;
};

export function processMarketTick(state: AppState, quotes: Quote[], now: number = Date.now(), opts: TickOptions = {}): TickResult {
  if (quotes.length === 0) return { state, changed: false, fills: [], alerts: [] };
  const ok = (next: AppState, prev: AppState): AppState | null => (next === prev || !opts.validate ? next : opts.validate(next));

  let current = state;
  let fills: FillEvent[] = [];
  const fillable = quotes.filter((q) => canFillOrder(q, now, opts.session));
  if (fillable.length) {
    const filled = runFillEngine(current, fillable);
    const checked = ok(filled.state, current);
    if (checked) {
      current = checked;
      fills = filled.events;
    }
  }

  let alerts: AlertEvent[] = [];
  const alertable = quotes.filter(canTriggerAlert);
  if (alertable.length) {
    const alerted = checkAlerts(current, alertable);
    const checked = ok(alerted.state, current);
    if (checked) {
      current = checked;
      alerts = alerted.events;
    }
  }

  const snapped = maybeRecordSnapshot(current, quotes, now);
  const checkedSnap = ok(snapped, current);
  if (checkedSnap) current = checkedSnap;

  return { state: current, changed: current !== state, fills, alerts };
}
