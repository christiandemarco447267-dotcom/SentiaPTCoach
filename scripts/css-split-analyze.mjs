// One-off analysis for F32: which style rules can only ever match inside the app (/app/**), judged from
// the class names the source files of each route can produce. Those move to src/app/app/app.css, which
// only /app/** pages load; everything else stays in the shared files the root layout imports.
// Usage: node scripts/css-split-analyze.mjs [--write]
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { requiredClasses, routeTokens } from "./css-routes.mjs";
import path from "node:path";
import postcss from "postcss";

const root = process.cwd();
const { A, M, MO, L, appDir } = routeTokens(root);
const CSS_FILES = ["globals.css", "polish.css", "fixpass.css", "publish.css", "accounts.css", "help.css", "plans.css"];

function classify(sel) {
  const req = requiredClasses(sel);
  const appOnly = req.some((c) => A.has(c) && !M.has(c));
  const landingOnly = req.some((c) => L.has(c) && !A.has(c) && !MO.has(c));
  const dead = req.some((c) => !A.has(c) && !M.has(c));
  // Landing-only rules are ~1 KB: not worth a second file, they stay shared (`landingOnly` is reported only).
  void landingOnly;
  return appOnly ? "app" : dead ? "dead" : "shared";
}

function ruleKind(rule) {
  const kinds = new Set(rule.selectors.map(classify));
  if (kinds.size === 1) return [...kinds][0];
  // A rule whose selectors are only app/dead or only landing/dead moves with its live part.
  if ([...kinds].every((k) => k === "app" || k === "dead")) return "app";
  if ([...kinds].every((k) => k === "landing" || k === "dead")) return "landing";
  return "shared";
}

const out = { base: {}, app: [], landing: [] };
const report = { moved: { app: 0, landing: 0 }, bytes: { app: 0, landing: 0, base: 0 }, dead: [], pinned: 0 };

function contextOf(node) {
  const ctx = [];
  for (let p = node.parent; p && p.type !== "root"; p = p.parent) if (p.type === "atrule") ctx.unshift(`@${p.name} ${p.params}`);
  return ctx;
}

// Cascade: a moved rule now comes AFTER every shared rule. That changes the result only where a later
// shared rule of the same specificity sets the same property on the same element. Such a moved rule is
// "pinned": it stays where it was. Same-element is judged by (a) the two subjects sharing a class (a
// later media/state override of the same component), (b) a subject with no class at all (tags,
// attributes), or (c) the pairs seen matching one element on real pages (scripts/css-split-pins.txt, from
// work/qa-tools/css-split-compare.mjs PART=conflicts). Repeated until nothing changes.
function specificity(sel) {
  const s = sel.replace(/::?[\w-]+(\((?:[^()]|\([^()]*\))*\))?/g, (m) => (m.startsWith("::") ? " PE " : " PC "));
  const ids = (s.match(/#[\w-]+/g) || []).length;
  const cls = (s.match(/\.[\w-]+|\[[^\]]+\]/g) || []).length + (s.match(/ PC /g) || []).length;
  const els = (s.replace(/\[[^\]]+\]|\.[\w-]+|#[\w-]+/g, " ").match(/(^|[\s>+~(])[a-zA-Z][\w-]*/g) || []).length + (s.match(/ PE /g) || []).length;
  return [ids, cls, els].join(",");
}
const subjectClasses = (sel) => {
  const parts = sel.trim().split(/\s*[\s>+~]\s*/);
  return requiredClasses(parts[parts.length - 1] || "");
};
const family = (p) => p.replace(/^-(webkit|moz|ms)-/, "").split("-")[0];
const PINS = new Set(existsSync(path.join(root, "scripts/css-split-pins.txt")) ? readFileSync(path.join(root, "scripts/css-split-pins.txt"), "utf8").split("\n").map((l) => l.trim()).filter(Boolean) : []);

const entries = [];
let order = 0;
const asts = {};
for (const file of CSS_FILES) {
  const ast = postcss.parse(readFileSync(path.join(appDir, file), "utf8"), { from: file });
  asts[file] = ast;
  ast.walkRules((rule) => {
    if (rule.parent?.type === "atrule" && /keyframes$/.test(rule.parent.name)) return;
    order += 1;
    const kind = ruleKind(rule);
    if (kind === "dead") report.dead.push(`${file}: ${rule.selector}`);
    entries.push({ rule, file, order, id: `${file}#${order}`, kind, selector: rule.selector, ctx: contextOf(rule), props: rule.nodes.filter((n) => n.type === "decl").map((n) => n.prop) });
  });
}
const isMoved = (e) => e.kind === "app" && !e.pinned;
const conflicts = [];
for (let round = 0; round < 50; round += 1) {
  let changed = false;
  conflicts.length = 0;
  for (const r of entries.filter(isMoved)) {
    if (PINS.has(r.id)) {
      r.pinned = true;
      changed = true;
      continue;
    }
    for (const s of entries) {
      if (isMoved(s) || s.order < r.order) continue;
      const shared = r.props.filter((p) => s.props.some((q) => q === p || family(q) === family(p)));
      if (!shared.length) continue;
      for (const rs of r.selector.split(",")) {
        for (const ss of s.selector.split(",")) {
          if (specificity(rs.trim()) !== specificity(ss.trim())) continue;
          const rc = subjectClasses(rs);
          const sc = subjectClasses(ss);
          if (sc.length === 0 || rc.length === 0 || rc.some((c) => sc.includes(c))) {
            if (!r.pinned) {
              r.pinned = true;
              changed = true;
            }
          } else conflicts.push(`${r.id} [${rs.trim()}]  vs later shared ${s.id} [${ss.trim()}]  props: ${[...new Set(shared)].join(" ")}`);
        }
      }
    }
  }
  if (!changed) break;
}
const finalConflicts = conflicts.filter((c) => !entries.find((e) => c.startsWith(e.id + " "))?.pinned);
conflicts.length = 0;
conflicts.push(...finalConflicts);
report.pinned = entries.filter((e) => e.pinned).length;

for (const file of CSS_FILES) {
  const moved = postcss.root();
  for (const e of entries.filter((x) => x.file === file && isMoved(x))) {
    report.moved.app += 1;
    let dest = moved;
    for (const c of e.ctx) {
      const last = dest.last;
      const [name, ...params] = c.slice(1).split(" ");
      if (last && last.type === "atrule" && `@${last.name} ${last.params}` === c) dest = last;
      else {
        const at = postcss.atRule({ name, params: params.join(" ") });
        dest.append(at);
        dest = at;
      }
    }
    dest.append(e.rule.clone());
    e.rule.remove();
  }
  asts[file].walkAtRules((at) => {
    if (at.nodes && at.nodes.length === 0) at.remove();
  });
  out.base[file] = asts[file].toString();
  if (moved.nodes.length) out.app.push(`/* ---- from ${file} ---- */\n${moved.toString()}`);
}

for (const k of ["app", "landing"]) report.bytes[k] = out[k].join("\n").length;
report.bytes.base = Object.values(out.base).reduce((n, t) => n + t.length, 0);
console.log(JSON.stringify(report.moved), JSON.stringify(report.bytes), "pinned:", report.pinned, "dead rules:", report.dead.length, "remaining cross-class cascade pairs:", conflicts.length);
writeFileSync("/tmp/css-conflicts.txt", conflicts.join("\n") + "\n");
writeFileSync("/tmp/css-dead.txt", report.dead.join("\n") + "\n");
if (process.argv.includes("--write")) {
  for (const [file, text] of Object.entries(out.base)) writeFileSync(path.join(appDir, file), text);
  const header = (what) => `/* ${what}\n   Split out of the shared stylesheets (F32): loaded only where it can match. Generated by\n   scripts/css-split-analyze.mjs from the class names each route's components use; edit freely. */\n`;
  writeFileSync(path.join(appDir, "app", "app.css"), header("In-app screens (/app/**): trading, portfolio, watchlist, coach, settings…") + out.app.join("\n"));
}
