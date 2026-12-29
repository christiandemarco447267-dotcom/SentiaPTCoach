import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Dec 21, 2026 speed pass: the app frame and each page's title are part of the static HTML, so a
// phone draws them before any script runs (Lighthouse's LCP element). These guards keep that.
const read = (...parts: string[]) => readFileSync(join(process.cwd(), "src", ...parts), "utf8");

test("account check draws the workspace frame (no storage mode) instead of a full-screen loading card", () => {
  const gate = read("components", "auth", "auth-gate.tsx");
  const sentia = gate.slice(gate.indexOf("export function AuthGate"), gate.indexOf("if (account)"));
  assert.match(sentia, /if \(loading\) return <>\{children\(null\)\}<\/>;/);
});

test("AppProvider activates nothing until a storage mode arrives", () => {
  const store = read("lib", "store.tsx");
  assert.match(store, /mode: StorageMode \| null/);
  assert.match(store, /if \(modeKey === null\) return;\s*activate\(/);
});

test("account loading keeps the page mounted (header never blinks out)", () => {
  const shell = read("components", "app-shell.tsx");
  const body = shell.slice(shell.indexOf("function ShellBody"), shell.indexOf("function Shell("));
  assert.doesNotMatch(body, /return <Loading/);
  assert.match(body, /\{children\}/);
});

test("Trade title is outside the Suspense boundary (prerendered)", () => {
  const page = read("app", "app", "trade", "page.tsx");
  assert.ok(page.indexOf("<PageHeader") > -1 && page.indexOf("<PageHeader") < page.indexOf("<Suspense"));
  assert.doesNotMatch(read("components", "trade-view.tsx"), /<PageHeader/);
});

test("Dashboard header renders before the workspace loads, with nothing device-specific", () => {
  const home = read("components", "dashboard-home.tsx");
  const beforeLoaded = home.slice(home.indexOf("export function DashboardHome"), home.indexOf("if (!loaded)"));
  // greeting() reads this device's clock: only once loaded (never in the static HTML).
  assert.match(beforeLoaded, /loaded \? greeting\(\) :/);
  assert.match(home, /if \(!loaded\) \{\s*return \(\s*<div className="stack gap-lg animate-in">\s*\{header\}/);
});

// Dec 29, 2026 first-load pass: Portfolio, Watchlist and Insights draw their real title and a
// page-shaped frosted skeleton in the static HTML too (they used to show only a generic shimmer).
for (const [file, title, constName] of [
  ["portfolio-view.tsx", "Portfolio", "PORTFOLIO_SUBTITLE"],
  ["watchlist-view.tsx", "Watchlist", "WATCHLIST_SUBTITLE"],
  ["insights-view.tsx", "Insights", "INSIGHTS_SUBTITLE"],
] as const) {
  test(`${title} loading state shows its prerendered title and the same subtitle as the loaded page`, () => {
    const src = read("components", file);
    assert.match(src, new RegExp(`return <PageLoading title="${title}" subtitle=\\{${constName}\\} variant="\\w+"`));
    // The loaded page uses the same subtitle constant, so the header text never changes on load.
    assert.match(src, new RegExp(`subtitle=\\{${constName}\\}`));
    assert.doesNotMatch(src, /return <Loading \/>;/);
  });
}

test("page skeletons are plain markup (no hooks or device reads, so hydration matches)", () => {
  const ui = read("components", "ui.tsx");
  const block = ui.slice(ui.indexOf("export type SkeletonVariant"), ui.indexOf("export function Panel("));
  assert.ok(block.length > 200);
  assert.doesNotMatch(block, /use(State|Effect|App|Memo|LayoutEffect)\(|window\.|localStorage|Date\(|Math\.random/);
});

test("Trade shows the order-ticket skeleton both before and while the workspace loads", () => {
  assert.match(read("app", "app", "trade", "page.tsx"), /<Loading header=\{false\} variant="trade" \/>/);
  assert.match(read("components", "trade-view.tsx"), /return <Loading header=\{false\} variant="trade" \/>;/);
});
