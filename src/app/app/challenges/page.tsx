import type { Metadata } from "next";
import { pageMetadata } from "@/lib/site";
import { ChallengesView } from "@/components/challenges-view";

export const metadata: Metadata = pageMetadata("/app/challenges", {
  title: "Challenges",
  description: "Earn badges for good investing habits: written plans, diversification and patience.",
});

export default function Page() {
  return <ChallengesView />;
}
