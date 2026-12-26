// Dec 25, 2026 (10:30 PM) UI tweaks: toasts wait while a dialog is open (never cover its buttons), the one-time
// realistic-mode tip, and comparing the current run with past runs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { anyDialogOpen, OPEN_DIALOG_SELECTOR } from "./dialog-open";
import { changeAccountSize } from "./past-runs";
import { realisticTipText } from "./realistic";
import { compareRuns } from "./run-compare";
import { buy, createInitialState, dismissRealisticTip, rememberLeague, sell, showRealisticTip, updateSettings } from "./storage";
import { must } from "./test-must";
import { createToastQueue } from "./toast-queue";
import { AppStateSchema } from "./types";

/** A fake clock for the toast queue. */
function fakeTimers() {
  let now = 0;
  let seq = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    setTimer: (fn: () => void, ms: number) => {
      seq += 1;
      timers.set(seq, { at: now + ms, fn });
      return seq as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimer: (t: ReturnType<typeof setTimeout>) => void timers.delete(t as unknown as number),
    advance(ms: number) {
      now += ms;
      for (const [id, t] of [...timers]) {
        if (t.at <= now) {
          timers.delete(id);
          t.fn();
        }
      }
    },
    pending: () => timers.size,
  };
}

test("toasts: held while a dialog is open (no clock running), then shown for the full time after it closes", () => {
  const clock = fakeTimers();
  let changes = 0;
  const q = createToastQueue({ ttlMs: 9000, max: 4, onChange: () => (changes += 1), setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  const a = q.push({ title: "Now using real market prices", body: "", tone: "info" });
  clock.advance(5000);
  q.hold(true); // a dialog opened
  assert.equal(clock.pending(), 0, "clocks stopped while held");
  q.push({ title: "Order filled", body: "", tone: "gain" });
  clock.advance(60_000);
  assert.equal(q.list().length, 2, "nothing expires while a dialog is open");
  q.hold(false); // dialog closed
  assert.equal(clock.pending(), 2);
  clock.advance(8999);
  assert.equal(q.list().length, 2, "each gets the full time after the dialog closes");
  clock.advance(1);
  assert.equal(q.list().length, 0);
  assert.ok(changes >= 5);
  // Dismiss + cap.
  for (let i = 0; i < 6; i++) q.push({ title: `t${i}`, body: "", tone: "info" });
  assert.deepEqual(
    q.list().map((t) => t.title),
    ["t2", "t3", "t4", "t5"],
    "only the newest 4 kept",
  );
  assert.equal(clock.pending(), 4, "dropped toasts' timers cleared");
  q.dismiss(must(q.list()[0]).id);
  assert.equal(q.list().length, 3);
  assert.equal(clock.pending(), 3);
  q.dismiss(a); // already gone: no-op
  q.hold(true);
  q.hold(true); // idempotent
  assert.equal(q.held(), true);
});

test("toasts: what counts as an open dialog (the always-mounted, closed drawer does not)", () => {
  assert.equal(OPEN_DIALOG_SELECTOR, ".modal-overlay, .drawer.open, .help-panel");
  assert.equal(anyDialogOpen({ querySelector: () => null } as unknown as ParentNode), false);
  assert.equal(anyDialogOpen({ querySelector: () => ({}) } as unknown as ParentNode), true);
  assert.equal(anyDialogOpen(null), false);
  const ui = readFileSync(path.join(process.cwd(), "src/components/ui.tsx"), "utf8");
  assert.match(ui, /useEffect\(\(\) => holdToasts\(dialogOpen\), \[dialogOpen\]\)/, "ToastHost holds toasts while a dialog is open");
  assert.match(ui, /\(dialogOpen \? \[\] : toasts\)\.map/, "and draws none over it");
});

test("realistic tip: shown only while realistic mode is on and applying, until dismissed", () => {
  const fresh = createInitialState(10_000, { starter: false });
  assert.equal(fresh.settings.realisticMode, true, "new accounts start with it on");
  assert.equal(showRealisticTip(fresh), true);
  const dismissed = dismissRealisticTip(fresh);
  assert.equal(showRealisticTip(dismissed), false);
  assert.equal(dismissed.achievements.realisticTipDismissed, true);
  assert.equal(dismissRealisticTip(dismissed), dismissed, "idempotent");
  const off = updateSettings(fresh, { realisticMode: false });
  assert.equal(showRealisticTip(off), false, "off accounts never see it");
  assert.equal(showRealisticTip(rememberLeague(fresh, "ABC123")), false, "paused in a league");
  // Saved state keeps the flag and older saves without it still parse (no version bump).
  const parsed = AppStateSchema.parse(JSON.parse(JSON.stringify(dismissed)));
  assert.equal(parsed.achievements.realisticTipDismissed, true);
  const legacy = JSON.parse(JSON.stringify(fresh));
  delete legacy.achievements.realisticTipDismissed;
  assert.equal(AppStateSchema.parse(legacy).achievements.realisticTipDismissed, undefined);
  // The dismissal survives starting a new run (achievements are kept).
  assert.equal(changeAccountSize(dismissed, 25_000).achievements.realisticTipDismissed, true);
});

test("realistic tip text", () => {
  assert.equal(realisticTipText(0.05, 0), "Realistic mode is on: market orders fill 0.05% worse than the quote, like a real broker.");
  assert.equal(realisticTipText(0.1, 1), "Realistic mode is on: market orders fill 0.1% worse than the quote, like a real broker, plus $1.00 commission per trade.");
  assert.equal(realisticTipText(0, 2), "Realistic mode is on: trades cost what a real broker would charge, plus $2.00 commission per trade.");
});

test("compare runs: current run first, then past runs newest first, with return, trades, win rate, best/worst", () => {
  const plain = updateSettings(createInitialState(10_000, { starter: false }), { realisticMode: false });
  let s = buy(plain, { symbol: "AAPL", shares: 10, price: 100 });
  s = sell(s, { symbol: "AAPL", shares: 5, price: 120 }); // +100
  s = sell(s, { symbol: "AAPL", shares: 5, price: 90 }); // -50
  s = changeAccountSize(s, 25_000, { endValue: 10_050 });
  s = buy(s, { symbol: "MSFT", shares: 2, price: 200 });
  s = sell(s, { symbol: "MSFT", shares: 2, price: 250 }); // +100
  s = changeAccountSize(s, 50_000, { endValue: 25_100 });
  s = buy(s, { symbol: "NVDA", shares: 1, price: 100 });
  const cols = compareRuns(s, 49_990);
  assert.deepEqual(
    cols.map((c) => c.label),
    ["Run 3", "Run 2", "Run 1"],
  );
  const [cur, r2, r1] = [must(cols[0]), must(cols[1]), must(cols[2])];
  assert.equal(cur.current, true);
  assert.equal(cur.endedAt, null);
  assert.equal(cur.startingSize, 50_000);
  assert.equal(cur.endValue, 49_990);
  assert.equal(cur.trades, 1);
  assert.equal(cur.winRatePct, null, "no closed trades yet");
  assert.equal(r1.startingSize, 10_000);
  assert.equal(r1.endValue, 10_050);
  assert.equal(r1.trades, 3);
  assert.equal(r1.winRatePct, 50);
  assert.equal(r1.closed, 2);
  assert.equal(r1.best?.symbol, "AAPL");
  assert.equal(r1.best?.gain, 100);
  assert.equal(r1.worst?.gain, -50);
  assert.ok(r1.returnPct !== null && Math.abs(r1.returnPct - 0.5) < 0.01, `simple return ${r1.returnPct}`);
  assert.equal(r2.winRatePct, 100);
  assert.equal(r2.worst, null);
  assert.equal(r2.partial, false);
  assert.ok(r2.endedAt && r2.startedAt <= r2.endedAt);
});

test("compare runs: a fresh account with no past runs is just the current run", () => {
  const cols = compareRuns(createInitialState(10_000), null);
  assert.equal(cols.length, 1);
  assert.equal(must(cols[0]).current, true);
});
