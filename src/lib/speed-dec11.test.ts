// Guards for the Dec 11, 2026 mobile speed pass.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const root = path.resolve(__dirname, "..", "..");
const read = (...p: string[]) => readFileSync(path.join(root, ...p), "utf8");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx)$/.test(name) && !name.endsWith(".test.ts") ? [full] : [];
  });
}

test("only src/lib/zod-api.ts imports from 'zod' (the full z namespace pulls every locale into the bundle)", () => {
  const offenders = sourceFiles(path.join(root, "src"))
    .filter((f) => !f.endsWith(path.join("lib", "zod-api.ts")))
    .filter((f) => /from\s+["']zod["']/.test(readFileSync(f, "utf8")))
    .map((f) => path.relative(root, f));
  assert.deepEqual(offenders, []);
});

test("the dashboard fade-in never starts fully transparent (it delayed the reported first paint)", () => {
  const css = read("src", "app", "globals.css");
  const fadeUp = css.slice(css.indexOf("@keyframes fade-up"), css.indexOf("@keyframes fade-up") + 400);
  assert.match(fadeUp, /from\s*\{[^}]*opacity:\s*0\.01/);
});

test("app menu links wait for the page to settle before prefetching", () => {
  const shell = read("src", "components", "app-shell.tsx");
  assert.match(shell, /prefetch=\{settled \? null : false\}/);
  assert.match(shell, /<KeyboardShortcuts \/>/); // hosts the search palette: must not be deferred
});
