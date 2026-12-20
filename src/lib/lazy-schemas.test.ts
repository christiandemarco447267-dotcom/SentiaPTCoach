// Guard: Zod schemas must stay lazy (built on first use, not at module load).
// Building them at import time costs phones script time on every /app page (Dec 2026 speed pass).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AppStateSchema, getAppStateSchema, getSchemas, schemasBuilt } from "./types";
import { LeagueNameSchema, parseMember } from "./leagues";
import { parseStoredHistory, toStoredMessages } from "./coach-history";
import { lazySchema } from "./lazy-schema";

test("importing types.ts does not build the app-state schemas", () => {
  assert.equal(schemasBuilt(), false);
});

test("schemas are built once on first parse and reused", () => {
  const bad = AppStateSchema.safeParse({});
  assert.equal(bad.success, false);
  assert.equal(schemasBuilt(), true);
  assert.equal(getSchemas(), getSchemas());
  assert.equal(getAppStateSchema(), getSchemas().AppStateSchema);
});

test("lazySchema builds on first call only", () => {
  let builds = 0;
  const get = lazySchema(() => ({ n: ++builds }));
  assert.equal(builds, 0);
  const a = get();
  const b = get();
  assert.equal(builds, 1);
  assert.equal(a, b);
});

test("lazy league and coach-history parsers still validate", () => {
  assert.equal(LeagueNameSchema.parse("  Desk crew  "), "Desk crew");
  assert.throws(() => LeagueNameSchema.parse(""));
  assert.equal(parseMember("u1", { displayName: "A", disciplineScore: 50, monthlyReturnPct: null })?.uid, "u1");
  assert.equal(parseMember("u1", { displayName: "", disciplineScore: 50, monthlyReturnPct: null }), null);
  const saved = toStoredMessages([{ id: 1, role: "user", text: "hi" }]);
  assert.equal(saved.length, 1);
  assert.deepEqual(parseStoredHistory(JSON.stringify({ v: 1, updatedAt: 1, messages: saved })), saved);
});

// Static guard: no schema built at the top level of these modules. A top-level
// `const X = z.object(...)` (or z.string(), z.array(), ...) would run on every page load.
test("no top-level Zod schema construction in app-state modules", () => {
  for (const file of ["types.ts", "leagues.ts", "coach-history.ts"]) {
    const src = readFileSync(join(process.cwd(), "src", "lib", file), "utf8");
    const offenders = src.split("\n").filter((line) => /^(export )?const \w+\s*(:[^=]+)?=\s*z\./.test(line));
    assert.deepEqual(offenders, [], `${file} builds a Zod schema at load: ${offenders.join(" | ")}`);
  }
});
