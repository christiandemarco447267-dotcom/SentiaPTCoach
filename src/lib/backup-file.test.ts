// F03 (Dec 23, 2026): a downloaded backup can be too large to restore.
// The assessment's account: 1,000 planned buys and 20 lengthy notes → a 1,064,472-byte download, while
// Settings refused files over 1,000,000 bytes. The download must always be importable again.
import assert from "node:assert/strict";
import { test } from "node:test";
import { addThesis, buy, createInitialState, deposit, exportStateJson, importStateJson, serializeState } from "./storage";
import { backupFileBytes, exportSizeWarning, importSizeError, MAX_IMPORT_BYTES } from "./backup-file";
import { LIMITS } from "./validation";

function bigAccount() {
  let s = createInitialState();
  s = deposit(s, 900_000_000);
  const why = "Buying because the plan says so and the setup matches my written rules for entries. ".repeat(4).slice(0, 300);
  const exit = "Sell at the target, at the stop, or the day the thesis breaks, whichever comes first. ".repeat(4).slice(0, 300);
  for (let i = 0; i < LIMITS.maxTransactions; i += 1) s = buy(s, { symbol: "AAPL", shares: 1, price: 100 + (i % 50) }, "planned buy", { plan: { why, exit, risk: 50 } });
  const note = "Long investment note with context, risks and what would change my mind. ".repeat(60).slice(0, LIMITS.rationaleMax);
  for (let i = 0; i < 20; i += 1) s = addThesis(s, { symbol: "MSFT", title: `Note ${i}`, rationale: note, risks: note.slice(0, LIMITS.risksMax) });
  return s;
}

test("F03: the backup download of a large valid account can be imported back", () => {
  const state = bigAccount();
  const pretty = serializeState(state);
  const file = exportStateJson(state);
  // The old download (pretty-printed) of this account went past the old 1,000,000-byte import limit.
  assert.ok(backupFileBytes(pretty) > 1_000_000, `pretty export was ${backupFileBytes(pretty)} bytes`);
  assert.ok(backupFileBytes(file) < backupFileBytes(pretty));
  assert.equal(importSizeError(backupFileBytes(file)), null);
  assert.equal(exportSizeWarning(file), null);
  const back = importStateJson(file);
  assert.equal(back.transactions.length, state.transactions.length);
  assert.equal(back.theses.length, state.theses.length);
  assert.equal(back.cash, state.cash);
});

test("F03: sizes are checked in bytes, and only files past the limit are refused", () => {
  assert.equal(backupFileBytes("学"), 3);
  assert.ok(importSizeError(MAX_IMPORT_BYTES + 1));
  assert.equal(importSizeError(MAX_IMPORT_BYTES), null);
});
