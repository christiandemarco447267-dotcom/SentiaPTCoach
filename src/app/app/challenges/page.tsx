import type { Metadata } from "next";
import { pageMetadata } from "@/lib/site";
import { ChallengesView } from "@/components/challenges-view";
import { PageGate } from "@/components/plan-gate";

export const metadata: Metadata = pageMetadata("/app/challenges", {
  title: "Challenges",
  description: "Earn badges for good investing habits: written plans, diversification and patience.",
});

export default function Page() {
  return (
    <PageGate
      feature="challenges"
      title="Challenges"
      subtitle="Earn badges for good investing habits: written plans, diversification and patience."
      points={["Weekly goals that build a steady routine", "Badges for plans, reviews, diversification and patience", "Streaks that reward showing up"]}
    >
      <ChallengesView />
    </PageGate>
  );
}
