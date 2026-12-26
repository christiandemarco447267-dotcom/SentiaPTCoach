// In-app toasts (order fills, price alerts, "Now using real market prices"...) with a hold (Dec 25, 2026):
// while a dialog, sheet, the nav drawer or the help panel is open, toasts are held back instead of drawn
// over it (on a phone they used to cover the dialog's buttons). Held toasts don't expire; when the dialog
// closes they show, each with a fresh display time. Pure apart from the timer functions passed in, so it is
// unit-tested in ui-dec25-final.test.ts.
export type ToastTone = "gain" | "loss" | "info";
export type Toast = { id: number; title: string; body: string; tone: ToastTone; fx?: "badge" };

type Timer = ReturnType<typeof setTimeout>;
export type ToastQueueOptions = {
  ttlMs: number;
  max: number;
  onChange: () => void;
  setTimer?: (fn: () => void, ms: number) => Timer;
  clearTimer?: (t: Timer) => void;
};

export function createToastQueue({ ttlMs, max, onChange, setTimer = setTimeout, clearTimer = clearTimeout }: ToastQueueOptions) {
  let list: Toast[] = [];
  let seq = 0;
  let held = false;
  const timers = new Map<number, Timer>();

  const disarm = (id: number) => {
    const t = timers.get(id);
    if (t !== undefined) clearTimer(t);
    timers.delete(id);
  };
  const arm = (id: number) => {
    disarm(id);
    timers.set(
      id,
      setTimer(() => dismiss(id), ttlMs),
    );
  };
  function dismiss(id: number) {
    disarm(id);
    if (!list.some((t) => t.id === id)) return;
    list = list.filter((t) => t.id !== id);
    onChange();
  }

  return {
    /** Every queued toast (shown, or waiting while held). */
    list: () => list,
    held: () => held,
    push(toast: Omit<Toast, "id">): number {
      seq += 1;
      const id = seq;
      const next = [...list, { ...toast, id }];
      for (const dropped of next.slice(0, Math.max(0, next.length - max))) disarm(dropped.id);
      list = next.slice(-max);
      if (!held) arm(id);
      onChange();
      return id;
    },
    dismiss,
    /** Hold (a dialog opened: stop the clocks, draw nothing) or release (show them, each for the full time). */
    hold(on: boolean) {
      if (on === held) return;
      held = on;
      if (on) for (const id of [...timers.keys()]) disarm(id);
      else for (const t of list) arm(t.id);
      onChange();
    },
  };
}
