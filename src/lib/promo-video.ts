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

export type PromoDiagEvent = "error" | "source-error" | "playing" | "sound-on";

type MediaLike = {
  error: { code: number; message?: string } | null;
  currentSrc: string;
  readyState: number;
  networkState: number;
  muted?: boolean;
  volume?: number;
  paused?: boolean;
  /** WebKit/Safari only: the file's audio tracks as the player sees them. */
  audioTracks?: { length: number };
};

/**
 * Dec 31, 2026 (no sound inline on his iPhone with the silent switch on, while the same file opened on its own
 * had sound): on iOS a page's audio session type starts as "auto", and an inline video that STARTED MUTED
 * (our muted autoplay preview) puts the page in the "ambient" category, which the ring/silent switch silences.
 * Unmuting the element later does not reliably move it back (WebKit bugs 237322 / 323022), so the tap that
 * turns the sound on also declares the page's audio as media playback, which the silent switch does not mute.
 * Set only when the visitor asks for sound (never for the silent preview, so it never stops their music),
 * back to "auto" when they mute. Safari 16.4+/iOS 17+; other browsers have no navigator.audioSession.
 */
type AudioSessionLike = { type: string };
type AudioSessionNavigator = { audioSession?: AudioSessionLike };

export function audioSessionType(nav: unknown): string | undefined {
  const s = (nav as AudioSessionNavigator | null | undefined)?.audioSession;
  return s && typeof s.type === "string" ? s.type : undefined;
}

/** Sound on: ask iOS for the playback category (plays through the silent switch). Returns whether it was set. */
export function requestPlaybackAudio(nav: unknown): boolean {
  const s = (nav as AudioSessionNavigator | null | undefined)?.audioSession;
  if (!s) return false;
  try {
    if (s.type !== "playback") s.type = "playback";
    return s.type === "playback";
  } catch {
    return false;
  }
}

/** Sound off: hand the audio session back to the browser ("auto"), only if we were the ones who set "playback". */
export function releasePlaybackAudio(nav: unknown): void {
  const s = (nav as AudioSessionNavigator | null | undefined)?.audioSession;
  if (!s) return;
  try {
    if (s.type === "playback") s.type = "auto";
  } catch {
    /* ignore */
  }
}

/** The file name of a video URL without its query ("sentia-promo-wide-v4.mp4"). */
export function fileNameOf(url: string): string {
  return (url.split(/[?#]/)[0] ?? "").split("/").pop() ?? "";
}

export function promoDiag(
  event: PromoDiagEvent,
  v: MediaLike | null,
  extra: {
    src?: string;
    attempt?: number;
    t?: number;
    vertical?: boolean;
    online?: boolean;
    sw?: boolean;
    el?: "main" | "bare";
    /** navigator.audioSession.type ("auto" | "playback" | …) when the browser has it. */
    as?: string;
    /** What the page's Mute button shows (true = sound off), to compare with the element's own muted. */
    ui?: boolean;
  },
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
    if (typeof v.muted === "boolean") out.muted = v.muted;
    if (typeof v.volume === "number" && Number.isFinite(v.volume)) out.vol = Math.round(v.volume * 100) / 100;
    if (typeof v.paused === "boolean") out.paused = v.paused;
    if (v.audioTracks && typeof v.audioTracks.length === "number") out.at = v.audioTracks.length;
  }
  if (typeof extra.attempt === "number") out.attempt = extra.attempt;
  if (typeof extra.t === "number" && Number.isFinite(extra.t)) out.t = Math.round(extra.t * 10) / 10;
  if (typeof extra.vertical === "boolean") out.vertical = extra.vertical;
  if (typeof extra.online === "boolean") out.online = extra.online;
  if (typeof extra.sw === "boolean") out.sw = extra.sw; // page controlled by the service worker
  if (extra.el) out.el = extra.el; // which <video>: the styled player or the bare fallback
  if (extra.as) out.as = extra.as.slice(0, 20);
  if (typeof extra.ui === "boolean") out.ui = extra.ui;
  return out;
}

/** The bare fallback player's URL after every <source> failed once: the same cut, a fresh cache key (bypasses any bad copy). */
export function retryUrl(src: string, now: number): string {
  return `${src}${src.includes("?") ? "&" : "?"}r=${now.toString(36)}`;
}
