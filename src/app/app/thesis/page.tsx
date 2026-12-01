import type { Metadata } from "next";
import { pageMetadata } from "@/lib/site";
import { ThesisView } from "@/components/thesis-view";

export const metadata: Metadata = pageMetadata("/app/thesis", {
  title: "Investment theses",
  description: "Write and track an investment thesis for every position you hold.",
});

export default function ThesisPage() {
  return <ThesisView />;
}
