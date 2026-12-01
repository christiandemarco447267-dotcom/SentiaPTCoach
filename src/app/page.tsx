import type { Metadata } from "next";
import { Landing } from "@/components/landing";
import { canonicalUrl } from "@/lib/site";

// Title, description and share card come from the root layout; the home page adds its canonical URL.
export const metadata: Metadata = {
  alternates: { canonical: canonicalUrl("/") },
};

export default function HomePage() {
  return <Landing />;
}
