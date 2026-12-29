// Pull to refresh (Dec 28, 2026), touch devices only: on Home, Portfolio, Trade and Watchlist a swipe
// down from the very top of the page refreshes quotes (and, signed in, checks the account for changes
// from another device). Pure helpers (unit-tested in order-size-dec28.test.ts).
//
// The page never moves: html/body already have overscroll-behavior-y: none (no rubber band, no
// browser pull-to-refresh), and the listeners are passive, so scrolling is never blocked. Only a
// small spinner slides down from the top.

/** Pages with pull to refresh (paths without the trailing slash). */
export const PULL_REFRESH_PATHS = ["/app", "/app/portfolio", "/app/trade", "/app/watchlist"] as const;

/** Window event a signed-in workspace listens for to check the account copy right away. */
export const ACCOUNT_REFRESH_EVENT = "sentia:refresh-account";

/** How far (px, after damping) the spinner must travel before letting go refreshes. */
export const PULL_THRESHOLD = 64;
/** The spinner never travels further than this. */
export const PULL_MAX = 96;

export function pullRefreshOn(pathname: string | null | undefined): boolean {
  if (!pathname) return false;
  const p = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  return (PULL_REFRESH_PATHS as readonly string[]).includes(p);
}

/** Finger travel → spinner travel: half the distance, capped (feels like resistance). */
export function pullDistance(dy: number): number {
  if (!Number.isFinite(dy) || dy <= 0) return 0;
  return Math.min(PULL_MAX, dy * 0.5);
}

/**
 * Decides whether a touch that has moved (dx, dy) from its start is a pull (true), clearly not one
 * (false: sideways or upward), or too small to tell yet (null).
 */
export function pullIntent(dx: number, dy: number): boolean | null {
  if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return null;
  if (dy <= 0) return false;
  return Math.abs(dy) > Math.abs(dx) * 1.2;
}

export function shouldRefresh(distance: number): boolean {
  return distance >= PULL_THRESHOLD;
}
