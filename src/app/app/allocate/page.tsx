import type { Metadata } from "next";
import { pageMetadata } from "@/lib/site";
import { AllocateView } from "@/components/allocate-view";

export const metadata: Metadata = pageMetadata("/app/allocate", {
  title: "Allocation",
  description: "See how your paper portfolio is spread across sectors and funds, and plan a better balance.",
});

export default function AllocatePage() {
  return <AllocateView />;
}
