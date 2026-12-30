// Landing promo video helpers (src/lib/promo-video.ts) + the files and markup it relies on.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import {
  MUTE_KEY,
  PROMO,
  VERTICAL_QUERY,
  isAutoplayBlocked,
  pickOrientation,
  readMutedPref,
  saveMutedPref,
  shouldRestartOnUnmute,
} from "./promo-video";

const root = path.resolve(__dirname, "../..");
const pub = (p: string) => path.join(root, "public", p);

function memStorage() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
}

test("sound is on by default; the visitor's own Mute choice is remembered", () => {
  const s = memStorage();
  assert.equal(readMutedPref(s), false);
  saveMutedPref(s, true);
  assert.equal(s.m.get(MUTE_KEY), "1");
  assert.equal(readMutedPref(s), true);
  saveMutedPref(s, false);
  assert.equal(readMutedPref(s), false);
  assert.equal(readMutedPref(null), false);
  const broken = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("full"); } };
  assert.equal(readMutedPref(broken), false);
  assert.doesNotThrow(() => saveMutedPref(broken, true));
});

test("autoplay-policy rejections are told apart from other play() errors", () => {
  assert.equal(isAutoplayBlocked({ name: "NotAllowedError" }), true);
  assert.equal(isAutoplayBlocked({ name: "AbortError" }), false);
  assert.equal(isAutoplayBlocked(new Error("x")), false);
  assert.equal(isAutoplayBlocked(null), false);
});

test("first tap restarts only when more than 5 s played muted", () => {
  assert.equal(shouldRestartOnUnmute(3, 0), false);
  assert.equal(shouldRestartOnUnmute(5, 0), false);
  assert.equal(shouldRestartOnUnmute(5.5, 0), true);
  assert.equal(shouldRestartOnUnmute(12, 10), false);
  assert.equal(shouldRestartOnUnmute(40, null), false);
  assert.equal(shouldRestartOnUnmute(Number.NaN, 0), false);
});

test("orientation: phones upright get the vertical cut; the CSS uses the same query", () => {
  assert.equal(pickOrientation(true), "vertical");
  assert.equal(pickOrientation(false), "wide");
  const css = readFileSync(path.join(root, "src/app/polish.css"), "utf8");
  assert.ok(css.includes(`@media ${VERTICAL_QUERY}`), "polish.css must use VERTICAL_QUERY for the 9:16 box");
});

test("video, poster and caption files exist and stay under the 25 MiB asset cap (target ≤ 8 MB)", () => {
  for (const cut of [PROMO.wide, PROMO.vertical]) {
    for (const f of [cut.src, cut.poster]) assert.ok(existsSync(pub(f)), f);
    assert.ok(statSync(pub(cut.src)).size <= 8 * 1024 * 1024, `${cut.src} too big`);
    assert.ok(statSync(pub(cut.poster)).size <= 150 * 1024, `${cut.poster} too big`);
    assert.match(cut.src, /^\/video\/.+-v\d+\.mp4$/, "videos are versioned (1-year immutable cache) and under /video/ (range Worker)");
  }
  const vtt = readFileSync(pub(PROMO.captions), "utf8");
  assert.ok(vtt.startsWith("WEBVTT"));
  assert.ok(vtt.includes("Start free at sentiacoach.com"));
  const cues = vtt.match(/\d\d:\d\d:\d\d\.\d{3} --> \d\d:\d\d:\d\d\.\d{3}/g) ?? [];
  assert.ok(cues.length >= 20);
});

test("hosting: /video/* runs the range Worker; the old screenshots are gone", () => {
  const toml = readFileSync(path.join(root, "hosting/wrangler.toml"), "utf8");
  assert.match(toml, /run_worker_first = \["\/video\/\*"\]/);
  assert.match(toml, /main = "site-worker.ts"/);
  assert.match(toml, /binding = "ASSETS"/);
  assert.equal(existsSync(pub("inside")), false);
  const landing = readFileSync(path.join(root, "src/components/landing.tsx"), "utf8");
  assert.ok(!landing.includes("/inside/"));
  assert.ok(landing.includes("<PromoVideo />"));
});

test("Dec 30 hotfix: video is playable from the HTML and Play runs inside the tap", () => {
  const tsx = readFileSync(path.join(root, "src/components/promo-video.tsx"), "utf8");
  assert.match(tsx, /preload="metadata"/);
  assert.match(tsx, /<source src=\{assetPath\(PROMO\.vertical\.src\)\} type="video\/mp4" media=\{VERTICAL_QUERY\}/);
  assert.match(tsx, /src=\{assetPath\(PROMO\.wide\.src\)\}/);
  assert.doesNotMatch(tsx, /setArmed|pendingPlay/, "no deferred play after a state change (iOS drops the gesture)");
  assert.match(tsx, /p = v\.play\(\);/, "play() called synchronously in the press handler");
  assert.match(tsx, /setNativeControls\(true\)/, "refused play falls back to native controls");
  assert.match(tsx, /<noscript>/);
  assert.match(tsx, /className="promo-cover" onClick=\{onPlayPressed\}/);
});

test("Dec 30 v3: posters are versioned with the cut and the player buffers ahead once the video is near", () => {
  for (const cut of [PROMO.wide, PROMO.vertical]) {
    const v = cut.src.match(/-v(\d+)\.mp4$/)?.[1];
    assert.ok(v, cut.src);
    assert.ok(cut.poster.endsWith(`-poster-v${v}.webp`), `${cut.poster} must carry the cut's version (frame 1 of ${cut.src})`);
  }
  assert.ok(PROMO.captions.endsWith(`-v${PROMO.wide.src.match(/-v(\d+)\.mp4$/)?.[1]}.en.vtt`), "captions match the cut");
  const tsx = readFileSync(path.join(root, "src/components/promo-video.tsx"), "utf8");
  assert.match(tsx, /v\.preload = "auto"/);
  assert.match(tsx, /rootMargin: "150% 0px"/);
});
