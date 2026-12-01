import type { Metadata } from "next";
import { pageMetadata } from "@/lib/site";
import { CoachView } from "@/components/coach-view";

export const metadata: Metadata = pageMetadata("/app/coach", {
  title: "Ask Sentia",
  description: "Ask Sentia about your paper portfolio: concentration, cash, theses, biases and your Discipline Score.",
});

export default function Page() {
  return <CoachView />;
}
