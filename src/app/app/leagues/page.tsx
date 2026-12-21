import type { Metadata } from "next";
import { Suspense } from "react";
import { LeaguesView } from "@/components/leagues-view";
import { Loading } from "@/components/ui";

export const metadata: Metadata = {
  title: "Friend leagues",
  description: "Compete with friends on discipline and returns using play money.",
  robots: { index: false },
};

// LeaguesView does its own gating: signed out → a sign-in prompt; any signed-in plan → join by invite and
// see leaderboards; only Elite also gets "Create a league" (Dec 21, 2026).
export default function Page() {
  return (
    <Suspense fallback={<Loading />}>
      <LeaguesView />
    </Suspense>
  );
}
