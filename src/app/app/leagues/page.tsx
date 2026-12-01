import type { Metadata } from "next";
import { Suspense } from "react";
import { LeaguesView } from "@/components/leagues-view";
import { Loading } from "@/components/ui";
import { PageGate } from "@/components/plan-gate";

export const metadata: Metadata = {
  title: "Friend leagues",
  description: "Compete with friends on discipline and returns using play money.",
  robots: { index: false },
};

export default function Page() {
  return (
    <PageGate
      feature="leagues"
      title="Friend leagues"
      subtitle="Compete with friends on discipline and returns using play money."
      points={["Private leagues with an invite code", "Leaderboards that score process as well as returns", "Everyone trades play money, so it's all practice"]}
    >
      <Suspense fallback={<Loading />}>
        <LeaguesView />
      </Suspense>
    </PageGate>
  );
}
