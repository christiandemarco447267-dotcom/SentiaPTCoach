// Dec 23, 2026 assessment fixes: tests, build and docs (F33, F34, F35, F36, F58).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { workerTestGate } from "./worker-test-gate";

const root = process.cwd();
const read = (p: string) => readFileSync(path.join(root, p), "utf8");

test("F58: missing worker dependencies fail in CI instead of silently skipping the recovery tests", () => {
  assert.deepEqual(workerTestGate(true, {}), {});
  assert.ok(workerTestGate(false, {}).skip, "a local run without worker/ deps may skip");
  assert.throws(() => workerTestGate(false, { CI: "true" }), /dependencies are not installed/);
  assert.throws(() => workerTestGate(false, { SENTIA_REQUIRE_WORKER_TESTS: "1" }), /dependencies are not installed/);
  const ci = read(".github/workflows/ci.yml");
  assert.match(ci, /npm ci --prefix worker/, "CI installs the worker's dependencies");
  assert.match(ci, /SENTIA_REQUIRE_WORKER_TESTS: "1"/);
  assert.match(read("src/lib/trade-log-dec20.test.ts"), /workerTestGate\(workerDeps\)/);
});

test("F36: the Android device test expects Sentia's own package name", () => {
  const appId = /appId:\s*"([^"]+)"/.exec(read("capacitor.config.ts"))?.[1];
  assert.equal(appId, "com.sentia.papertrading");
  assert.ok(read("android/app/build.gradle").includes(`applicationId "${appId}"`));
  const java = read("android/app/src/androidTest/java/com/sentia/papertrading/ExampleInstrumentedTest.java");
  assert.ok(java.includes(`assertEquals("${appId}", appContext.getPackageName())`));
  assert.match(java, /^package com\.sentia\.papertrading;/m);
  assert.equal(existsSync(path.join(root, "android/app/src/androidTest/java/com/getcapacitor/myapp/ExampleInstrumentedTest.java")), false);
});

test("F35: customer-facing deletion text names Sentia's own account service, not Firebase/Firestore", () => {
  const page = read("src/app/delete-account/page.tsx");
  assert.doesNotMatch(page, /Firebase|Firestore/);
  assert.match(page, /Sentia API/);
  assert.doesNotMatch(read("README.md"), /Firebase variables are now wired/);
  assert.match(read("store-assets/PRIVACY_ANSWERS.md"), /Accounts \(Sentia accounts/);
});

test("F33: the service worker caps each cache and drops the oldest files first", () => {
  const code = read("public/sw.js");
  const sandbox = { module: { exports: {} as Record<string, unknown> }, self: { location: { href: "https://x.test/sw.js" }, addEventListener: () => undefined }, URL };
  vm.runInNewContext(code, sandbox);
  const evict = sandbox.module.exports.keysToEvict as (k: string[], max: number) => string[];
  const limits = sandbox.module.exports.CACHE_LIMITS as Record<string, number>;
  // (arrays from the sandbox are compared by value)
  assert.equal(JSON.stringify(evict(["a", "b", "c", "d"], 2)), '["a","b"]');
  assert.equal(JSON.stringify(evict(["a"], 2)), "[]");
  assert.ok(Object.values(limits).every((n) => n > 0 && n <= 500));
  assert.doesNotMatch(code, /c\.put\(req, copy\)/, "every cache write goes through the capped helper");
});

test("F34: a second static export can't 'recover' files a running export has parked", async () => {
  const { createStash } = (await import(path.join(root, "scripts", "static-stash.mjs"))) as {
    createStash: (root: string, moves?: [string, string][], pid?: number) => { acquire(): void; release(): void; lock: string };
  };
  const dir = mkdtempSync(path.join(os.tmpdir(), "stash-"));
  mkdirSync(path.join(dir, "src/app/api"), { recursive: true });
  writeFileSync(path.join(dir, "src/app/api/route.ts"), "x");
  writeFileSync(path.join(dir, "src/proxy.ts"), "y");
  const first = createStash(dir, undefined, process.pid);
  first.acquire();
  assert.equal(existsSync(path.join(dir, "src/app/api")), false, "parked while building");
  // Another live process in the same folder is refused, and the parked files stay parked.
  const second = createStash(dir, undefined, process.ppid);
  assert.throws(() => second.acquire(), /Another static export/);
  assert.equal(existsSync(path.join(dir, "src/app/api")), false);
  first.release();
  assert.equal(readFileSync(path.join(dir, "src/app/api/route.ts"), "utf8"), "x");
  assert.equal(existsSync(first.lock), false);
  // An interrupted run (its process is gone) is recovered by the next one.
  const crashed = createStash(dir, undefined, 2_147_483_000);
  crashed.acquire();
  const next = createStash(dir, undefined, process.pid);
  next.acquire();
  next.release();
  assert.equal(readFileSync(path.join(dir, "src/proxy.ts"), "utf8"), "y");
});
