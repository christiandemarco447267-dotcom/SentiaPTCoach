import type { Metadata } from "next";
import { pageMetadata } from "@/lib/site";
import { TimeMachineView } from "@/components/time-machine-view";
import { PageGate } from "@/components/plan-gate";

export const metadata: Metadata = pageMetadata("/app/time-machine", {
  title: "Time Machine",
  description: "Replay real market history with play money and see if you can beat the S&P 500.",
});

export default function Page() {
  return (
    <PageGate
      feature="timeMachine"
      title="Time Machine"
      subtitle="Replay real market history with play money and see if you can beat the S&P 500."
      points={["Jump into real moments: the 2008 financial crisis, the COVID crash, the 2021 meme & tech run", "Trade day by day with real historical prices", "See how your choices compare with simply holding the S&P 500"]}
    >
      <TimeMachineView />
    </PageGate>
  );
}
