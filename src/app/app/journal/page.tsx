import type { Metadata } from "next";
import { pageMetadata } from "@/lib/site";
import { JournalView } from "@/components/journal-view";

export const metadata: Metadata = pageMetadata("/app/journal", {
  title: "Trade journal",
  description: "Every paper trade with its plan, mood and lesson, so you can learn from your own decisions.",
});

export default function Page() {
  return <JournalView />;
}
