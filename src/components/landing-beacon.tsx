"use client";
// Landing page: the first funnel step (once per device) and, when usage counts are allowed, a page
// view for "/". Sends nothing with Do Not Track / GPC or after "No thanks" (lib/analytics.ts).
import { useEffect } from "react";
import { browserAsksNotToTrack, readConsent, trackFunnel, trackPageView } from "@/lib/analytics";
import { probeSentiaCoachApi } from "@/lib/api-config";

export function LandingBeacon() {
  useEffect(() => {
    trackFunnel("landing");
    if (readConsent() !== "granted" || browserAsksNotToTrack()) return;
    trackPageView(window.location.pathname);
    // Only for people who allowed counts: link to the API so the count can be sent from this page.
    void probeSentiaCoachApi();
  }, []);
  return null;
}
