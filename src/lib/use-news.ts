"use client";

import { useCallback, useEffect, useState } from "react";
import { fetchNews, type NewsAnswer } from "./news";
import { useApiConfigured } from "./use-api-configured";

export type NewsView = { status: "loading" } | { status: "ready"; data: NewsAnswer } | { status: "error" | "offline" | "off" };

/** Dec 29, 2026: headlines for `symbols` (empty = Market today); re-asks once if the server had some pending. */
export function useNews(symbols: readonly string[], opts: { per?: number; limit?: number; enabled?: boolean } = {}) {
  const key = symbols.join(",");
  const { per, limit } = opts;
  // The built-in API turns on once /health answers; until then keep the skeleton (no API after 10 s: "off").
  const linked = useApiConfigured();
  const enabled = (opts.enabled ?? true) && linked;
  const [view, setView] = useState<NewsView>({ status: "loading" });
  const [now, setNow] = useState(() => Date.now());
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (linked) return;
    const t = setTimeout(() => setView((v) => (v.status === "loading" ? { status: "off" } : v)), 10_000);
    return () => clearTimeout(t);
  }, [linked]);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const syms = key ? key.split(",") : [];
    const load = (fresh: boolean, again: boolean) => {
      void fetchNews(syms, { per, limit, fresh }).then((r) => {
        if (!alive) return;
        setNow(Date.now());
        if (r.ok) {
          setView({ status: "ready", data: r.data });
          if (again && r.data.pending.length) retry = setTimeout(() => load(true, false), 20_000);
        } else setView((v) => (v.status === "ready" ? v : { status: r.reason }));
      });
    };
    load(tick > 0, true);
    const clock = setInterval(() => setNow(Date.now()), 60_000);
    const online = () => load(true, false);
    window.addEventListener("online", online);
    return () => {
      alive = false;
      if (retry) clearTimeout(retry);
      clearInterval(clock);
      window.removeEventListener("online", online);
    };
  }, [key, per, limit, enabled, tick]);

  const reload = useCallback(() => {
    setView({ status: "loading" });
    setTick((t) => t + 1);
  }, []);
  return { view, now, reload };
}
