import type { Metadata } from "next";
import { pageMetadata } from "@/lib/site";
import { DashboardHome } from "@/components/dashboard-home";

export const metadata: Metadata = pageMetadata("/app", {
  title: "Dashboard",
  description: "Your paper-trading dashboard: portfolio value, Discipline Score and your next step.",
});

export default function AppHomePage() {
  return <DashboardHome />;
}
