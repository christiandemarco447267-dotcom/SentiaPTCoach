// The Time Machine's state changes, handed to the store by the Time Machine module itself.
//
// Its price history (src/data/time-machine.json) is big and only the Time Machine page uses it,
// so the store doesn't import it: the page loads it, and loading it registers these operations.
// Every caller is on that page, so they are always registered before they are used.
import type * as TimeMachine from "./time-machine";

export type ReplayOps = Pick<typeof TimeMachine, "startReplay" | "replayTrade" | "stepReplay" | "endReplay">;

let ops: ReplayOps | null = null;

export function provideReplayOps(next: ReplayOps): void {
  ops = next;
}

export function replayOps(): ReplayOps {
  if (!ops) throw new Error("The Time Machine isn't loaded yet. Open the Time Machine page and try again.");
  return ops;
}
