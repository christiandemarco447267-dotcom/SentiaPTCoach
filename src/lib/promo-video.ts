// Landing-page promo video: file names and the small decisions behind its sound/autoplay behaviour,
// kept pure so they are unit-tested (src/lib/promo-video-dec30.test.ts). UI: components/promo-video.tsx.

/** Videos live in /video/ (served through hosting/site-worker.ts for byte ranges); posters in /promo/. */
export const PROMO = {
  wide: { src: "/video/sentia-promo-wide-v4.mp4", poster: "/promo/sentia-promo-wide-poster-v4.webp", width: 1280, height: 720 },
  vertical: { src: "/video/sentia-promo-vertical-v4.mp4", poster: "/promo/sentia-promo-vertical-poster-v4.webp", width: 720, height: 1280 },
  captions: "/video/sentia-promo-v4.en.vtt",
  durationSeconds: 85,
} as const;

export type PromoOrientation = "wide" | "vertical";

/** Phones held upright (≤ 640 px wide, portrait) get the vertical cut; everything else the wide one. */
export const VERTICAL_QUERY = "(max-width: 640px) and (orientation: portrait)";

export function pickOrientation(matchesVertical: boolean): PromoOrientation {
  return matchesVertical ? "vertical" : "wide";
}

/** localStorage key for the visitor's own Mute/Unmute choice ("1" muted, "0" sound on). */
export const MUTE_KEY = "sentia.promo.muted";

type StorageLike = Pick<Storage, "getItem" | "setItem">;

/** True only when the visitor chose Mute themselves. The default is sound on. */
export function readMutedPref(storage: StorageLike | null | undefined): boolean {
  try {
    return storage?.getItem(MUTE_KEY) === "1";
  } catch {
    return false;
  }
}

export function saveMutedPref(storage: StorageLike | null | undefined, muted: boolean): void {
  try {
    storage?.setItem(MUTE_KEY, muted ? "1" : "0");
  } catch {
    /* private mode / storage full: the choice just isn't remembered */
  }
}

/** A play() rejection caused by the browser's autoplay policy (unmuted autoplay without a tap). */
export function isAutoplayBlocked(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { name?: unknown }).name === "NotAllowedError";
}

/**
 * When the first tap turns the sound on after a muted autoplay, start over if the visitor has
 * already missed more than 5 seconds of the voice-over.
 */
export function shouldRestartOnUnmute(currentTime: number, mutedSince: number | null): boolean {
  if (mutedSince === null || !Number.isFinite(currentTime)) return false;
  return currentTime - mutedSince > 5;
}

/**
 * Dec 31, 2026: the promo player reports a failed load (and its first successful start) to the site's /video/
 * Worker, which only logs it (hosting/site-worker.ts). Same origin, no cookies, no personal data: the browser's
 * own error code and message, which file, and the element's ready/network state.
 */
export const DIAG_PATH = "/video/diag";

export type PromoDiagEvent = "error" | "source-error" | "playing";

type MediaLike = {
  error: { code: number; message?: string } | null;
  currentSrc: string;
  readyState: number;
  networkState: number;
};

/** The file name of a video URL without its query ("sentia-promo-wide-v4.mp4"). */
export function fileNameOf(url: string): string {
  return (url.split(/[?#]/)[0] ?? "").split("/").pop() ?? "";
}

export function promoDiag(
  event: PromoDiagEvent,
  v: MediaLike | null,
  extra: { src?: string; attempt?: number; t?: number; vertical?: boolean; online?: boolean; sw?: boolean; el?: "main" | "bare" },
): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = { event };
  if (v?.error) {
    out.code = v.error.code;
    if (v.error.message) out.message = v.error.message.slice(0, 300);
  }
  const src = fileNameOf(extra.src ?? v?.currentSrc ?? "");
  if (src) out.src = src;
  if (v) {
    out.rs = v.readyState;
    out.ns = v.networkState;
  }
  if (typeof extra.attempt === "number") out.attempt = extra.attempt;
  if (typeof extra.t === "number" && Number.isFinite(extra.t)) out.t = Math.round(extra.t * 10) / 10;
  if (typeof extra.vertical === "boolean") out.vertical = extra.vertical;
  if (typeof extra.online === "boolean") out.online = extra.online;
  if (typeof extra.sw === "boolean") out.sw = extra.sw; // page controlled by the service worker
  if (extra.el) out.el = extra.el; // which <video>: the styled player or the bare fallback
  return out;
}

/** The bare fallback player's URL after every <source> failed once: the same cut, a fresh cache key (bypasses any bad copy). */
export function retryUrl(src: string, now: number): string {
  return `${src}${src.includes("?") ? "&" : "?"}r=${now.toString(36)}`;
}
