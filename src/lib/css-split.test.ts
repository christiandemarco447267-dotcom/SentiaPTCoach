// F32: styles only the in-app screens use live in src/app/app/app.css, which only /app/** pages load
// (the landing, legal and sign-in pages download ~38% less CSS). This guards the split: a rule moved
// there must not be able to match anything a non-app page renders, or that page would lose its style.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
// Plain JS helper shared with scripts/css-split-analyze.mjs.
import { requiredClasses, routeTokens } from "../../scripts/css-routes.mjs";

const root = process.cwd();
const appCss = readFileSync(path.join(root, "src/app/app/app.css"), "utf8");

function selectorsOf(css: string): string[] {
  const noComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const out: string[] = [];
  for (const m of noComments.matchAll(/([^{}]+)\{/g)) {
    const head = (m[1] ?? "").trim();
    if (!head || head.startsWith("@") || /^(from|to|\d+%)/.test(head)) continue;
    out.push(...head.split(",").map((s) => s.trim()).filter(Boolean));
  }
  return out;
}

test("F32: every rule in app.css needs a class only in-app screens render", () => {
  const { A, M } = routeTokens(root);
  const selectors = selectorsOf(appCss);
  assert.ok(selectors.length > 200, `app.css has its rules (${selectors.length})`);
  const leaks = selectors.filter((sel) => !requiredClasses(sel).some((c: string) => A.has(c) && !M.has(c)));
  assert.deepEqual(leaks, [], "these app.css selectors could match on a non-app page: move them back to the shared CSS");
});

test("F32: only the /app layout imports app.css; the root layout keeps the shared files", () => {
  const files: string[] = [];
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const p = path.join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(tsx?|css)$/.test(f) && !f.endsWith(".test.ts")) files.push(p);
    }
  };
  walk(path.join(root, "src"));
  const importers = files.filter((f) => /app\.css["']/.test(readFileSync(f, "utf8")));
  assert.deepEqual(importers.map((f) => path.relative(root, f)), ["src/app/app/layout.tsx"]);
  const rootLayout = readFileSync(path.join(root, "src/app/layout.tsx"), "utf8");
  for (const css of ["globals.css", "polish.css", "fixpass.css", "publish.css", "accounts.css", "help.css", "plans.css"]) {
    assert.match(rootLayout, new RegExp(`import "\\./${css.replace(".", "\\.")}"`));
  }
});
