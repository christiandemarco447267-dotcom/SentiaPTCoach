import { test } from "node:test";
import assert from "node:assert/strict";
import { globalConfig } from "zod/v4/core";
import { z } from "./zod";

test("zod runs jitless so the strict CSP (no unsafe-eval) never sees a Function() probe", () => {
  assert.equal(globalConfig.jitless, true);
  assert.deepEqual(z.object({ a: z.number() }).parse({ a: 1 }), { a: 1 });
});
