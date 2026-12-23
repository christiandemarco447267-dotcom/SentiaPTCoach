// Which class names each part of the site can produce (F32 CSS split). Shared by
// scripts/css-split-analyze.mjs (makes the split) and src/lib/css-split.test.ts (guards it).
import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

export function walk(dir, out = []) {
  for (const f of readdirSync(dir)) {
    const p = path.join(dir, f);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

export function resolveImport(from, spec, SRC = path.join(process.cwd(), "src")) {
  let base;
  if (spec.startsWith("@/")) base = path.join(SRC, spec.slice(2));
  else if (spec.startsWith(".")) base = path.resolve(path.dirname(from), spec);
  else return null;
  for (const ext of ["", ".tsx", ".ts", ".mts", "/index.tsx", "/index.ts"]) {
    const p = base + ext;
    if (existsSync(p) && statSync(p).isFile()) return p;
  }
  return null;
}

export function closure(entries) {
  const seen = new Set();
  const stack = [...entries];
  while (stack.length) {
    const f = stack.pop();
    if (seen.has(f) || !/\.(tsx?|mts)$/.test(f)) continue;
    seen.add(f);
    const text = readFileSync(f, "utf8");
    for (const m of text.matchAll(/(?:from\s+|import\s*\(\s*|import\s+)["']([^"']+)["']/g)) {
      const r = resolveImport(f, m[1]);
      if (r) stack.push(r);
    }
  }
  return seen;
}

export function tokensOf(files) {
  const tokens = new Set();
  const prefixes = new Set();
  for (const f of files) {
    const text = readFileSync(f, "utf8");
    for (const m of text.matchAll(/[A-Za-z_][\w-]*/g)) tokens.add(m[0]);
    for (const m of text.matchAll(/([A-Za-z_][\w-]*-)\$\{/g)) prefixes.add(m[1]);
  }
  return { tokens, prefixes, has: (c) => tokens.has(c) || [...prefixes].some((p) => c.startsWith(p)) };
}

/** Class-name sets: A = what /app/** pages can render, M = every other page, MO = M without the landing page, L = the landing page. */
export function routeTokens(root = process.cwd()) {
  const SRC = path.join(root, "src");
  const appDir = path.join(SRC, "app");
  const all = walk(appDir).filter((f) => /\.(tsx?)$/.test(f) && !f.includes(`${path.sep}api${path.sep}`));
  const isApp = (f) => f.startsWith(path.join(appDir, "app") + path.sep);
  const rootEntries = ["layout.tsx", "error.tsx", "not-found.tsx", "global-error.tsx"].map((f) => path.join(appDir, f)).filter(existsSync);
  const landingEntry = path.join(appDir, "page.tsx");
  const otherMarketing = all.filter((f) => !isApp(f) && f !== landingEntry && /(page|layout)\.tsx$/.test(f));
  const appEntries = all.filter(isApp);

  const A = tokensOf(closure([...rootEntries, ...appEntries]));
  const M = tokensOf(closure([...rootEntries, landingEntry, ...otherMarketing])); // every non-app route
  const MO = tokensOf(closure([...rootEntries, ...otherMarketing])); // non-app routes except the landing page
  const L = tokensOf(closure([landingEntry]));

  return { A, M, MO, L, appDir };
}

/** Classes an element must carry for this selector to match (ignoring :not/:is/:where/:has contents). */
export function requiredClasses(sel) {
  let s = sel;
  // strip functional pseudo-classes (repeat for nesting)
  for (let i = 0; i < 5; i += 1) s = s.replace(/:(not|is|where|has|matches)\((?:[^()]|\([^()]*\))*\)/g, "");
  return [...s.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map((m) => m[1]);
}

