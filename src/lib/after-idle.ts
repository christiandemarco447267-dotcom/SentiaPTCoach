"use client";

import { useSyncExternalStore } from "react";

// "The page has settled": the window `load` event has fired, a short pause has passed and the
// browser reports an idle moment. Work nobody is waiting for (prefetching every menu page,
// background watchers) waits for this, so a phone spends its first seconds drawing the screen
// the visitor asked for. Flips once per page load and stays true across in-app navigation.

/** Pause after `load` before the idle check (ms). */
export const SETTLE_DELAY_MS = 1200;
/** Longest wait for an idle moment once the pause is over (ms). */
const IDLE_TIMEOUT_MS = 2000;

let settled = false;
let scheduled = false;
const listeners = new Set<() => void>();

function markSettled() {
  if (settled) return;
  settled = true;
  for (const listener of listeners) listener();
}

function scheduleSettle() {
  if (scheduled || typeof window === "undefined") return;
  scheduled = true;
  const whenIdle = () => {
    if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(markSettled, { timeout: IDLE_TIMEOUT_MS });
    else setTimeout(markSettled, 0);
  };
  const afterLoad = () => setTimeout(whenIdle, SETTLE_DELAY_MS);
  if (document.readyState === "complete") afterLoad();
  else window.addEventListener("load", afterLoad, { once: true });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  scheduleSettle();
  return () => {
    listeners.delete(listener);
  };
}

const getSnapshot = () => settled;
const getServerSnapshot = () => false;

/** True once the page has loaded and gone idle (always false on the server). */
export function usePageSettled(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

// "The first screen has painted": two animation frames after the first subscriber mounts (with a
// timer fallback for background tabs). First-run overlays wait for this so their code downloads
// after the page the visitor opened is on screen, not ahead of it.
let painted = false;
let paintScheduled = false;
const paintListeners = new Set<() => void>();

function markPainted() {
  if (painted) return;
  painted = true;
  for (const listener of paintListeners) listener();
}

function subscribePainted(listener: () => void) {
  paintListeners.add(listener);
  if (!paintScheduled && typeof window !== "undefined") {
    paintScheduled = true;
    requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(markPainted, 0)));
    setTimeout(markPainted, 1000);
  }
  return () => {
    paintListeners.delete(listener);
  };
}

/** True once the first screen has been painted (always false on the server). */
export function useFirstPaintDone(): boolean {
  return useSyncExternalStore(subscribePainted, () => painted, getServerSnapshot);
}
