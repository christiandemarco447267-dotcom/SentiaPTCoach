"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { useApp } from "@/lib/store";
import { ACCOUNT_REFRESH_EVENT, PULL_THRESHOLD, pullDistance, pullIntent, pullRefreshOn, shouldRefresh } from "@/lib/pull-refresh";

/** Anything open on top of the page (dialogs, the drawer, help) turns the gesture off. */
const OVERLAY = ".modal-overlay, .drawer.open, .help-panel, .feedback-sheet";

/** The touch started inside something that scrolls on its own and isn't at its top (a list, a table). */
function insideScrolled(target: EventTarget | null): boolean {
  let el = target instanceof Element ? target : null;
  while (el && el !== document.body && el !== document.documentElement) {
    if (el instanceof HTMLElement && el.scrollTop > 0) return true;
    if (el.matches("input, textarea, select, [contenteditable='true'], .table-wrap, .combo-list")) return true;
    el = el.parentElement;
  }
  return false;
}

/**
 * Pull to refresh on touch devices (Home, Portfolio, Trade, Watchlist). Draws nothing until a pull
 * starts; desktop (hover + fine pointer) never attaches the listeners.
 */
export function PullToRefresh() {
  const pathname = usePathname();
  const { refreshMarket, market } = useApp();
  const [pull, setPull] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [done, setDone] = useState(false);
  const on = pullRefreshOn(pathname);
  const refreshRef = useRef(refreshMarket);
  const updatedRef = useRef(market.updatedAt);
  const startedAt = useRef<string | undefined>(undefined);
  useEffect(() => {
    refreshRef.current = refreshMarket;
  }, [refreshMarket]);
  useEffect(() => {
    updatedRef.current = market.updatedAt;
  }, [market.updatedAt]);

  useEffect(() => {
    if (!on || typeof window === "undefined") return;
    if (!window.matchMedia("(hover: none) and (pointer: coarse)").matches) return;
    let startX = 0;
    let startY = 0;
    let tracking = false;
    let pulling = false;
    let distance = 0;
    let busy = false;

    const reset = () => {
      tracking = false;
      pulling = false;
      distance = 0;
      setPull(0);
    };
    const onStart = (e: TouchEvent) => {
      if (busy || e.touches.length !== 1 || window.scrollY > 0 || document.querySelector(OVERLAY) || insideScrolled(e.target)) {
        tracking = false;
        return;
      }
      const t = e.touches[0];
      if (!t) return;
      startX = t.clientX;
      startY = t.clientY;
      tracking = true;
      pulling = false;
      distance = 0;
    };
    const onMove = (e: TouchEvent) => {
      if (!tracking) return;
      const t = e.touches[0];
      if (!t || window.scrollY > 0) {
        reset();
        return;
      }
      const dx = t.clientX - startX;
      const dy = t.clientY - startY;
      if (!pulling) {
        const intent = pullIntent(dx, dy);
        if (intent === null) return;
        if (!intent) {
          tracking = false;
          return;
        }
        pulling = true;
      }
      distance = pullDistance(dy);
      setPull(distance);
    };
    const onEnd = () => {
      if (!tracking) return;
      const go = pulling && shouldRefresh(distance);
      reset();
      if (!go) return;
      busy = true;
      setRefreshing(true);
      setDone(false);
      startedAt.current = updatedRef.current;
      const began = Date.now();
      refreshRef.current();
      window.dispatchEvent(new Event(ACCOUNT_REFRESH_EVENT));
      // Spin until new prices arrive (at least 0.7 s so it reads as a refresh, at most 4 s).
      const check = window.setInterval(() => {
        const elapsed = Date.now() - began;
        if ((elapsed >= 700 && updatedRef.current !== startedAt.current) || elapsed >= 4000) {
          window.clearInterval(check);
          busy = false;
          setRefreshing(false);
          setDone(true);
          window.setTimeout(() => setDone(false), 1500);
        }
      }, 100);
    };

    window.addEventListener("touchstart", onStart, { passive: true });
    window.addEventListener("touchmove", onMove, { passive: true });
    window.addEventListener("touchend", onEnd, { passive: true });
    window.addEventListener("touchcancel", reset, { passive: true });
    return () => {
      window.removeEventListener("touchstart", onStart);
      window.removeEventListener("touchmove", onMove);
      window.removeEventListener("touchend", onEnd);
      window.removeEventListener("touchcancel", reset);
    };
  }, [on]);

  if (!on) return null;
  const shown = refreshing ? PULL_THRESHOLD : pull;
  const ready = shouldRefresh(pull);
  return (
    <>
      <span className="sr-only" role="status" aria-live="polite">
        {refreshing ? "Refreshing prices…" : done ? "Prices refreshed." : ""}
      </span>
      {shown > 0 ? (
        <div
          className={`ptr${refreshing ? " ptr-busy" : ""}${ready ? " ptr-ready" : ""}`}
          data-testid="pull-refresh"
          aria-hidden="true"
          style={{ transform: `translate(-50%, ${Math.round(shown - 44)}px)`, opacity: Math.min(1, shown / PULL_THRESHOLD) }}
        >
          <RefreshCw size={18} style={refreshing ? undefined : { transform: `rotate(${Math.round(pull * 3)}deg)` }} />
        </div>
      ) : null}
    </>
  );
}
