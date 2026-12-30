// Landing-page promo video: file names and the small decisions behind its sound/autoplay behaviour,
// kept pure so they are unit-tested (src/lib/promo-video-dec30.test.ts). UI: components/promo-video.tsx.

/** Videos live in /video/ (served through hosting/site-worker.ts for byte ranges); posters in /promo/. */
export const PROMO = {
  wide: { src: "/video/sentia-promo-wide-v3.mp4", poster: "/promo/sentia-promo-wide-poster-v3.webp", width: 1280, height: 720 },
  vertical: { src: "/video/sentia-promo-vertical-v3.mp4", poster: "/promo/sentia-promo-vertical-poster-v3.webp", width: 720, height: 1280 },
  captions: "/video/sentia-promo-v3.en.vtt",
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
