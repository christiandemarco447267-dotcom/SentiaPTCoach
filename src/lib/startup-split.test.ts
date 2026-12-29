import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pickView, type StoreView } from "./store";

// Dec 21, 2026 speed pass round 3: less script before a page can draw and respond. These guards
// keep the split: what moved out of the first download, and how background changes are drawn.
const read = (...parts: string[]) => readFileSync(join(process.cwd(), "src", ...parts), "utf8");
const v = (rev: number, urgentRev: number): StoreView => ({ state: null, sync: { mode: null, status: "local" }, rev, urgentRev });

test("pickView: the visitor's own change draws at once", () => {
  const live = v(5, 5);
  assert.equal(pickView(live, v(4, 4)), live);
});

test("pickView: a background change draws from the background copy", () => {
  const live = v(6, 5);
  const deferred = v(5, 5);
  assert.equal(pickView(live, deferred), deferred);
});

test("pickView: never steps back to data older than the newest change the visitor made", () => {
  const live = v(7, 6);
  assert.equal(pickView(live, v(5, 5)), live);
  const caughtUp = v(6, 6);
  assert.equal(pickView(live, caughtUp), caughtUp);
});

test("store marks the visitor's changes (mutate, reset, import, restore) as urgent", () => {
  const store = read("lib", "store.tsx");
  const mutate = store.slice(store.indexOf("function mutate("), store.indexOf("function stepReplay"));
  assert.match(mutate, /markUrgent\(\);\s*setCurrent\(result\.state\)/);
  assert.match(store, /markUrgent\(\);\s*const prices = starterPricesFromCache\(\);\s*setCurrent\(noteReset\(current \? runOps\.resetWorkspace\(current, prices\) : mutations\.createInitialState\(undefined, \{ prices \}\), "reset"\)\)/);
  assert.match(store, /markUrgent\(\);\s*setCurrent\(next\);/);
  // Restore (Dec 23, 2026): the restore record is queued first, then the swap draws at once.
  assert.match(store, /queueRestore\(accountStorage\(\), mode\.uid, next, next\.updatedAt\);\s*markUrgent\(\);\s*setCurrent\(next\);/);
  // Clearing the workspace (sign-out, switching accounts) is always drawn at once.
  assert.match(store, /if \(urgentNext \|\| current === null\) urgentRev = rev;/);
});

test("the store doesn't load the Time Machine data or the challenge / report card catalogues", () => {
  const store = read("lib", "store.tsx");
  assert.doesNotMatch(store, /^import (?!type )[^;]*from "\.\/time-machine";/m);
  assert.doesNotMatch(store, /^import [^;]*from "\.\/challenges";/m);
  assert.doesNotMatch(store, /from "\.\/report-card"/);
  assert.match(store, /import\("\.\/challenges"\)/);
});

test("the Time Machine registers its state changes when its page loads it", async () => {
  const ops = await import("./replay-ops");
  const tm = await import("./time-machine");
  assert.equal(ops.replayOps().stepReplay, tm.stepReplay);
  assert.equal(ops.replayOps().startReplay, tm.startReplay);
});

test("moved helpers are the same functions under their old names", async () => {
  const [challenges, dip, reportCard, storage] = await Promise.all([import("./challenges"), import("./dip-watch"), import("./report-card"), import("./storage")]);
  assert.equal(challenges.trackDips, dip.trackDips);
  assert.equal(challenges.awardBadges, dip.awardBadges);
  assert.equal(challenges.DIP_THRESHOLD_PCT, -5);
  assert.equal(reportCard.upsertReport, storage.upsertReport);
});

test("trade screen loads the sizer, share button and dialogs after first paint", () => {
  const trade = read("components", "trade-view.tsx");
  for (const mod of ["position-sizer", "share-card", "trade-journal-dialogs"]) {
    assert.doesNotMatch(trade, new RegExp(`^import \\{[^}]*\\} from "\\./${mod}";`, "m"), mod);
    assert.match(trade, new RegExp(`import\\("\\./${mod}"\\)`), mod);
  }
});

test("error boundaries load the branded screen only when something breaks", () => {
  for (const file of ["error.tsx", "global-error.tsx"]) {
    const src = read("app", file);
    assert.doesNotMatch(src, /status-screen/, file);
    assert.match(src, /ErrorScreen/, file);
  }
});

test("Next's legacy client polyfills are swapped for the Safari 16 one", () => {
  const config = readFileSync(join(process.cwd(), "next.config.ts"), "utf8");
  assert.match(config, /"next\/dist\/build\/polyfills\/polyfill-module": "\.\/src\/polyfills\/next-polyfill-module\.js"/);
  assert.match(read("polyfills", "next-polyfill-module.js"), /URL\.canParse/);
});
