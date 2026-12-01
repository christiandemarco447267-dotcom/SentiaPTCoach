import type { Metadata } from "next";
import { pageMetadata } from "@/lib/site";
import { SettingsView } from "@/components/settings-view";

export const metadata: Metadata = pageMetadata("/app/settings", {
  title: "Settings",
  description: "Manage your profile, theme, notifications, backups and data for Sentia.",
});

export default function SettingsPage() {
  return <SettingsView />;
}
